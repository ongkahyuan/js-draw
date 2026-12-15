import { Vec2 } from '@js-draw/math';
import {
	BoundedLagFollower,
	defaultInputStabilizerOptions,
	InputStabilizerOptions,
} from './InputStabilizer';

const makeOptions = (overrides: Partial<InputStabilizerOptions> = {}) => ({
	...defaultInputStabilizerOptions,
	...overrides,
});

describe('BoundedLagFollower', () => {
	it('never leaves the allowed distance during a pointer jump', () => {
		const options = makeOptions();
		const follower = new BoundedLagFollower(Vec2.zero, options, 0);
		const target = Vec2.of(100, 0);

		follower.setTarget(target, 0);
		const result = follower.update(0);

		expect(result.point.distanceTo(target)).toBeCloseTo(options.minLagPx);
	});

	it('keeps constant-speed movement within the time budget', () => {
		const options = makeOptions({
			maxLagMs: 10,
			maxLagPx: 3,
			minLagPx: 0.4,
			settleTimeMs: 80,
		});
		const follower = new BoundedLagFollower(Vec2.zero, options, 0);
		const speedPerMs = 0.2;
		let time = 0;

		for (let i = 1; i <= 30; i++) {
			time = i * 16;
			const target = Vec2.of(speedPerMs * time, 0);
			follower.setTarget(target, time);
			const result = follower.update(time);

			expect(result.point.distanceTo(target)).toBeLessThanOrEqual(
				speedPerMs * options.maxLagMs + 1e-9,
			);
		}
	});

	it('settles completely within the settle time after the pointer stops', () => {
		const options = makeOptions({ settleTimeMs: 80 });
		const follower = new BoundedLagFollower(Vec2.zero, options, 0);
		const target = Vec2.of(20, 10);

		follower.setTarget(target, 0);
		follower.update(0);

		for (let time = 16; time < options.settleTimeMs; time += 16) {
			follower.update(time);
			expect(follower.getPosition().eq(target)).toBe(false);
		}

		const result = follower.update(options.settleTimeMs);
		expect(result.point.eq(target)).toBe(true);
		expect(follower.needsUpdate()).toBe(false);
	});

	it('connects directly to the target when finished', () => {
		const options = makeOptions({ settleTimeMs: 1000 });
		const follower = new BoundedLagFollower(Vec2.zero, options, 0);
		const target = Vec2.of(50, 50);

		follower.setTarget(target, 0);
		follower.update(0);

		const result = follower.finish(5);
		expect(result.point.eq(target)).toBe(true);
		expect(result.changed).toBe(true);
		expect(follower.needsUpdate()).toBe(false);
	});

	it('catches up after a long gap without producing invalid positions', () => {
		const options = makeOptions();
		const follower = new BoundedLagFollower(Vec2.zero, options, 0);
		const target = Vec2.of(1000, 500);

		follower.setTarget(target, 0);
		const result = follower.update(1000);

		expect(Number.isFinite(result.point.x)).toBe(true);
		expect(Number.isFinite(result.point.y)).toBe(true);
		expect(result.point.eq(target)).toBe(true);
	});
});
