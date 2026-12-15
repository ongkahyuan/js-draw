import {
	GestureCancelEvt,
	InputEvt,
	InputEvtType,
	PointerEvt,
	PointerMoveEvt,
	isPointerEvt,
} from '../../inputEvents';
import InputMapper from './InputMapper';
import Viewport from '../../Viewport';
import Editor from '../../Editor';
import { Point2, Vec2 } from '@js-draw/math';
import untilNextAnimationFrame from '../../util/untilNextAnimationFrame';

enum StabilizerType {
	AdaptiveSmoothing,
}

export interface InputStabilizerOptions {
	kind: StabilizerType.AdaptiveSmoothing;

	// Maximum distance, in screen pixels, that the stabilized point may trail the pointer.
	maxLagPx: number;

	// At normal writing speeds, the time by which the stabilized point may follow the
	// pointer. Slow input uses minLagPx instead.
	maxLagMs: number;

	// Distance budget available for smoothing very slow input. During slow movement this
	// permits stronger smoothing without a large spatial gap.
	minLagPx: number;

	// Time after the last pointer update at which a stationary pointer's stroke has
	// caught up completely.
	settleTimeMs: number;

	// Window over which pointer speed is measured. Net displacement over this window
	// suppresses back-and-forth tremor.
	speedWindowMs: number;

	// Time constants for the adaptive low-pass filter. Low-speed input uses the larger
	// value (more smoothing); fast input approaches the smaller value to reduce lag.
	maxSmoothingMs: number;
	minSmoothingMs: number;

	// Time constant used to smooth changes to the distance budget.
	budgetSmoothingMs: number;
}

export const defaultInputStabilizerOptions: InputStabilizerOptions = {
	kind: StabilizerType.AdaptiveSmoothing,

	maxLagPx: 6,
	maxLagMs: 16,
	minLagPx: 2,
	settleTimeMs: 100,
	speedWindowMs: 80,
	maxSmoothingMs: 80,
	minSmoothingMs: 10,
	budgetSmoothingMs: 80,
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const smoothstep = (value: number) => {
	const t = clamp(value, 0, 1);
	return t * t * (3 - 2 * t);
};

interface TargetSample {
	point: Point2;
	time: number;
}

export interface FollowerUpdate {
	point: Point2;
	changed: boolean;
}

interface FollowerResult extends FollowerUpdate {
	allowedLag: number;
}

/**
 * Smooths a point toward a target with an adaptive first-order filter.
 *
 * At low speeds the filter has a long time constant, which removes tremor. As speed
 * increases the time constant decreases so intentional motion is not followed by a
 * large gap. The filter gain is raised whenever necessary to keep the output inside
 * its distance budget, giving a hard lag bound without switching dynamics.
 *
 * This has no dependency on animation frames or the system clock. Times are passed in
 * explicitly so that the movement can be tested deterministically.
 *
 * @internal
 */
export class BoundedLagFollower {
	private position: Point2;
	private target: Point2;

	private lastUpdateTime: number;
	private lastTargetChangeTime: number;

	private samples: TargetSample[] = [];
	private hasMoved = false;
	private currentMovingLag: number;

	public constructor(
		start: Point2,
		private readonly options: InputStabilizerOptions,
		startTime: number,
	) {
		this.position = start;
		this.target = start;
		this.lastUpdateTime = startTime;
		this.lastTargetChangeTime = startTime;
		this.currentMovingLag = options.minLagPx;
		this.samples.push({ point: start, time: startTime });
	}

	public setTarget(point: Point2, time: number) {
		if (point.eq(this.target)) {
			return;
		}

		this.target = point;
		this.hasMoved = true;
		this.lastTargetChangeTime = time;

		// Keep enough history to measure speed and remove samples that can no longer
		// contribute to the speed estimate.
		const historyDuration = Math.max(this.options.speedWindowMs * 2, 100);
		this.samples.push({ point, time });
		while (this.samples.length > 2 && time - this.samples[0].time > historyDuration) {
			this.samples.shift();
		}
	}

	public getPosition() {
		return this.position;
	}

	public getTarget() {
		return this.target;
	}

	public needsUpdate() {
		return !this.position.eq(this.target);
	}

	/**
	 * Advances the follower to `time`. Calling this more than once with the same time
	 * still applies the lag constraint to the current position.
	 */
	public update(time: number): FollowerResult {
		const previousPosition = this.position;
		const deltaTimeMs = Math.max(0, time - this.lastUpdateTime);

		if (!this.hasMoved) {
			return { point: this.position, changed: false, allowedLag: 0 };
		}

		this.lastUpdateTime = time;
		const motion = this.getPointerMotion(time);
		const allowedLag = this.getAllowedLag(time, deltaTimeMs, motion.speed);

		if (allowedLag <= 0) {
			this.position = this.target;
		} else {
			const distance = this.position.distanceTo(this.target);
			if (distance > 0) {
				// A longer time constant means more smoothing. The spatial budget raises
				// the gain whenever needed so the time constant cannot create a gap larger
				// than allowed.
				const smoothingTime = clamp(
					allowedLag / Math.max(motion.speed, 1e-6),
					this.options.minSmoothingMs,
					this.options.maxSmoothingMs,
				);
				const smoothingGain = 1 - Math.exp(-deltaTimeMs / Math.max(0.1, smoothingTime));

				// Move at least far enough to remain within the hard distance budget. This
				// changes the filter gain continuously rather than projecting the position.
				const minimumGain = Math.max(0, 1 - allowedLag / distance);
				const gain = Math.max(smoothingGain, minimumGain);

				this.position = Vec2.of(
					this.position.x + (this.target.x - this.position.x) * gain,
					this.position.y + (this.target.y - this.position.y) * gain,
				);
			}
		}

		return {
			point: this.position,
			changed: !this.position.eq(previousPosition),
			allowedLag,
		};
	}

	/** Connects the stroke directly to its target, without waiting for it to settle. */
	public finish(time: number): FollowerUpdate {
		const previousPosition = this.position;
		this.position = this.target;
		this.lastUpdateTime = Math.max(this.lastUpdateTime, time);
		this.hasMoved = false;

		return {
			point: this.position,
			changed: !this.position.eq(previousPosition),
		};
	}

	private getAllowedLag(time: number, deltaTimeMs: number, speed: number): number {
		const desiredMovingLag = clamp(
			speed * this.options.maxLagMs,
			this.options.minLagPx,
			this.options.maxLagPx,
		);

		// Smooth the speed-dependent part of the budget so speed estimation noise does
		// not make the amount of smoothing jump between updates.
		if (deltaTimeMs > 0) {
			const smoothing = 1 - Math.exp(-deltaTimeMs / Math.max(1, this.options.budgetSmoothingMs));
			this.currentMovingLag += (desiredMovingLag - this.currentMovingLag) * smoothing;
		} else {
			this.currentMovingLag = desiredMovingLag;
		}

		// Use a smoothstep so shrinking starts gently and ends at exactly zero. A
		// stationary pointer then catches up completely within settleTimeMs.
		const timeSinceTargetChange = Math.max(0, time - this.lastTargetChangeTime);
		const settleFraction =
			1 - smoothstep(timeSinceTargetChange / Math.max(1, this.options.settleTimeMs));

		return this.currentMovingLag * Math.max(0, settleFraction);
	}

	private getPointerMotion(time: number): { speed: number; direction: Point2 } {
		const stationary = { speed: 0, direction: Vec2.zero };
		const latest = this.samples[this.samples.length - 1];
		if (!latest || time - latest.time > this.options.speedWindowMs) {
			// No recent pointer samples: the pointer has stopped.
			return stationary;
		}

		// Use net displacement over a window instead of consecutive samples. Small
		// back-and-forth tremor cancels, while sustained movement still has a large
		// displacement. This is deliberately slower than a velocity derivative: it is
		// used to choose smoothing strength, not to predict the next position.
		const windowStart = latest.time - this.options.speedWindowMs;
		let reference = this.samples[0];
		for (const sample of this.samples) {
			reference = sample;
			if (sample.time >= windowStart) {
				break;
			}
		}

		const elapsed = latest.time - reference.time;
		const displacementX = latest.point.x - reference.point.x;
		const displacementY = latest.point.y - reference.point.y;
		const displacement = Math.hypot(displacementX, displacementY);
		if (elapsed <= 0 || displacement <= 0) {
			return stationary;
		}

		return {
			speed: displacement / elapsed,
			direction: Vec2.of(displacementX / displacement, displacementY / displacement),
		};
	}
}

// Stabilizes input for a single cursor. This owns the animation-frame scheduling; the
// movement itself is handled by BoundedLagFollower.
class StylusInputStabilizer {
	private runLoop = true;
	private loopRunning = false;
	private readonly follower: BoundedLagFollower;
	private lastEmittedPoint: Point2;

	public constructor(
		start: Point2,
		// Emits a pointer motion event, returns true if the event was handled.
		private updatePointer: (screenPoint: Point2, timeStamp: number) => boolean,
		options: InputStabilizerOptions,
	) {
		this.lastEmittedPoint = start;
		this.follower = new BoundedLagFollower(start, options, performance.now());
	}

	public setTarget(point: Point2) {
		this.follower.setTarget(point, performance.now());
		this.ensureLoop();
	}

	private ensureLoop() {
		if (this.runLoop && !this.loopRunning && this.follower.needsUpdate()) {
			this.loopRunning = true;
			void this.loop();
		}
	}

	private async loop() {
		try {
			while (this.runLoop && this.follower.needsUpdate()) {
				await untilNextAnimationFrame();
				if (!this.runLoop) {
					break;
				}
				this.update();
			}
		} finally {
			this.loopRunning = false;
		}
	}

	// Produces at most one anchor point per animation frame. Pointer events only update
	// the target, so input arriving at a higher rate than the display cannot create
	// extra, irregularly sampled points in the stroke.
	public update(): boolean {
		const now = performance.now();
		const result = this.follower.update(now);

		if (result.changed && !result.point.eq(this.lastEmittedPoint)) {
			this.lastEmittedPoint = result.point;
			return this.updatePointer(result.point, now);
		}

		return false;
	}

	/** Finalizes the current stroke. */
	public finish() {
		this.runLoop = false;

		const result = this.follower.finish(performance.now());
		if (result.changed || !result.point.eq(this.lastEmittedPoint)) {
			this.lastEmittedPoint = result.point;
			this.updatePointer(result.point, performance.now());
		}
	}

	public cancel() {
		this.runLoop = false;
	}
}

export default class InputStabilizer extends InputMapper {
	private stabilizer: StylusInputStabilizer | null = null;
	private lastPointerEvent: PointerEvt | null = null;

	public constructor(
		private viewport: Viewport,
		private readonly options: InputStabilizerOptions = defaultInputStabilizerOptions,
	) {
		super();
	}

	private mapPointerEvent(event: PointerEvt | GestureCancelEvt) {
		// Don't store the last pointer event for use with pressure/button data --
		// this information can be very different for a pointerup event.
		if (isPointerEvt(event) && event.kind !== InputEvtType.PointerUpEvt) {
			this.lastPointerEvent = event;
		}

		// Only apply smoothing if there is a single pointer.
		if (
			event.kind === InputEvtType.GestureCancelEvt ||
			event.allPointers.length > 1 ||
			this.stabilizer === null
		) {
			return this.emit(event);
		}

		this.stabilizer.setTarget(event.current.screenPos);

		if (event.kind === InputEvtType.PointerMoveEvt) {
			// The animation-frame loop generates the smoothed point. Returning true keeps
			// the original move from being delivered without smoothing.
			return true;
		} else if (event.kind === InputEvtType.PointerUpEvt) {
			this.stabilizer.finish();
			return this.emit(event);
		} else {
			return this.emit(event);
		}
	}

	// Assumes that there is exactly one pointer that is currently down.
	private emitPointerMove(screenPoint: Point2, timeStamp: number) {
		if (!this.lastPointerEvent) {
			return false;
		}

		const pointer = this.lastPointerEvent.current
			.withScreenPosition(screenPoint, this.viewport)
			.withTimestamp(timeStamp);

		const event: PointerMoveEvt = {
			kind: InputEvtType.PointerMoveEvt,
			current: pointer,
			allPointers: [pointer],
		};

		const handled = this.emit(event);
		return handled;
	}

	public override onEvent(event: InputEvt): boolean {
		if (isPointerEvt(event) || event.kind === InputEvtType.GestureCancelEvt) {
			if (event.kind === InputEvtType.PointerDownEvt) {
				if (event.allPointers.length > 1) {
					// Do not attempt to stabilize multiple pointers.
					this.stabilizer?.cancel();
					this.stabilizer = null;
				} else {
					// Create a new stabilizer for the new stroke.
					this.stabilizer?.cancel();
					this.stabilizer = new StylusInputStabilizer(
						event.current.screenPos,
						(screenPoint, timeStamp) => this.emitPointerMove(screenPoint, timeStamp),
						this.options,
					);
				}
			}

			const handled = this.mapPointerEvent(event);

			if (
				event.kind === InputEvtType.PointerUpEvt ||
				event.kind === InputEvtType.GestureCancelEvt
			) {
				this.stabilizer?.cancel();
				this.stabilizer = null;
			}

			return handled;
		}

		return this.emit(event);
	}

	public static fromEditor(editor: Editor) {
		return new InputStabilizer(editor.viewport);
	}
}
