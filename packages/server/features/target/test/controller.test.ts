import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Animation, Snapshot } from '@bbmcp/contract';
import { afterAll, describe, expect, test } from 'vitest';
import { controllerCode } from '../controller.ts';
import { MINECRAFT, type MinecraftVersion } from '../mod.ts';

type Clip = [name: string, loop: Animation['loop'], from?: string, to?: string];
function creature(...clips: Clip[]): Snapshot {
	const animations = clips.map(([name, loop], i) => ({ name, loop, length: 20, uuid: `u${i}`, ref: `${name}~u${i}`, tracks: [{}] }));
	const recipes = Object.fromEntries(clips.flatMap(([, , from, to], i) => (from ? [[`u${i}`, [{ input: { start: { clip: from }, end: { clip: to } } }]]] : [])));
	return { project: { name: 'fox' }, meta: { ext: { animation: { recipes } } }, animations } as unknown as Snapshot;
}
const FULL: Clip[] = [['misc.idle', 'loop'], ['move.walk', 'loop'], ['move.walk_start', 'once', 'misc.idle', 'move.walk'], ['move.walk_stop', 'once', 'move.walk', 'misc.idle'], ['attack.bite', 'once'], ['misc.death', 'hold']];
const codeOf = (snapshot: Snapshot, version: MinecraftVersion = '1.21.1') => /```java\n(.*?)\n```/s.exec(controllerCode(snapshot, version, 6)[0])![1];

describe('the code for the entity class', () => {
	test('only clips that lead from one loop into the other become transitions', () => {
		const code = codeOf(creature(...FULL));
		expect(code).toContain('IDLE = RawAnimation.begin().thenLoop("misc.idle")');
		expect(code).toContain('WALK_START = RawAnimation.begin().thenPlay("move.walk_start").thenLoop("move.walk")');
		expect(code).toContain('DEATH = RawAnimation.begin().thenPlayAndHold("misc.death")');
		expect(codeOf(creature(FULL[0], FULL[1], FULL[4]))).toContain('return state.setAndContinue(state.isMoving() ? WALK : IDLE);');
		expect(codeOf(creature(FULL[0], FULL[4]))).toContain('return state.setAndContinue(IDLE);');
	});
	test('names are words that Java accepts, and none is there twice', () => {
		const names = [...codeOf(creature(['idle', 'loop'], ['attack.1', 'once'], ['attack.bite', 'once'], ['misc.bite', 'once'], ['blend', 'once'], ['日本', 'once'])).matchAll(/RawAnimation (\S+) =/g)].map((m) => m[1]);
		expect(names).toEqual(['IDLE', 'ATTACK_1', 'ATTACK_BITE', 'MISC_BITE', 'BLEND_2', 'CLIP_']);
	});
	test('1.20.1 keeps PlayState in another package', () => {
		expect(controllerCode(creature(...FULL), '1.20.1', 6)[0]).toContain('(import software.bernie.geckolib.core.animation.* and software.bernie.geckolib.core.object.PlayState)');
		expect(controllerCode(creature(...FULL), '1.21.1', 6)[0]).toContain('(import software.bernie.geckolib.animation.*)');
	});
});

const javac = spawnSync('javac', ['-version'], { encoding: 'utf8' });
const usable = javac.status === 0 && Number(/(\d+)/.exec(javac.stdout + javac.stderr)?.[1]) >= 17;
const work = mkdtempSync(join(tmpdir(), 'bbmcp-controller-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const { JAVA_TOOL_OPTIONS: _options, ...env } = process.env;
const run = (command: string, args: string[]) => new Promise<string>((resolve) => execFile(command, args, { env }, (_error, stdout, stderr) => resolve(stdout + stderr)));

/** The names of GeckoLib that the code uses, written from its public signatures. The bodies only hold what a test puts in. */
function stubs(version: MinecraftVersion): Record<string, string> {
	const old = version === '1.20.1', base = old ? 'software.bernie.geckolib.core' : 'software.bernie.geckolib', anim = `${base}.animation`, play = old ? `${base}.object` : anim;
	const at = (pkg: string, name: string, body: string) => [`${pkg.replaceAll('.', '/')}/${name}.java`, `package ${pkg};\nimport java.util.*; import java.util.function.*;${pkg === play ? '' : ` import ${play}.PlayState;`}\n${body}`];
	return Object.fromEntries([
		at(play, 'PlayState', 'public enum PlayState { CONTINUE, STOP }'),
		at(anim, 'Animation', 'public record Animation(String name) {}'),
		at(anim, 'AnimationProcessor', 'public class AnimationProcessor { public record QueuedAnimation(Animation animation) {} }'),
		at(anim, 'EasingType', 'public interface EasingType { EasingType EASE_IN_OUT_SINE = new EasingType() {}; }'),
		at(anim, 'RawAnimation', `public class RawAnimation { public final List<String> all = new ArrayList<>(); public static RawAnimation begin() { return new RawAnimation(); }
			public RawAnimation thenPlay(String s) { all.add(s); return this; } public RawAnimation thenLoop(String s) { all.add(s); return this; } public RawAnimation thenPlayAndHold(String s) { all.add(s); return this; } }`),
		at(anim, 'AnimationState', 'public class AnimationState<T> { public AnimationController<T> c; public boolean moves; public AnimationController<T> getController() { return c; } public boolean isMoving() { return moves; } public PlayState setAndContinue(RawAnimation a) { c.raw = a; return PlayState.CONTINUE; } }'),
		at(anim, 'AnimatableManager', 'public class AnimatableManager { public static class ControllerRegistrar { public AnimationController<?> one; public ControllerRegistrar add(AnimationController<?>... c) { one = c[0]; return this; } } }'),
		at(anim, 'AnimationController', `public class AnimationController<T> { public enum State { RUNNING, TRANSITIONING, PAUSED, STOPPED } public interface Handler<A> { PlayState handle(AnimationState<A> state); }
			public RawAnimation raw; public String playing; public State state = State.STOPPED; public boolean triggered, receives; public int blend; public final Handler<T> handler; public final Map<String, RawAnimation> triggers = new TreeMap<>();
			public AnimationController(T entity, String name, int blend, Handler<T> handler) { this.handler = handler; }
			public AnimationController<T> transitionLength(int ticks) { blend = ticks; return this; } public AnimationController<T> receiveTriggeredAnimations() { receives = true; return this; }
			public AnimationController<T> triggerableAnim(String name, RawAnimation a) { triggers.put(name, a); return this; } public AnimationController<T> setOverrideEasingTypeFunction(Function<T, EasingType> f) { return this; }
			public boolean isPlayingTriggeredAnimation() { return triggered; } public State getAnimationState() { return state; } public RawAnimation getCurrentRawAnimation() { return raw; }
			public AnimationProcessor.QueuedAnimation getCurrentAnimation() { return playing == null ? null : new AnimationProcessor.QueuedAnimation(new Animation(playing)); } }`),
	]);
}

describe.skipIf(!usable).concurrent.each(MINECRAFT)('compiled for %s', (version) => {
	test('blends into the first clip, joins the second, and plays the clips in between nowhere else', async ({ expect }) => {
		const [said] = controllerCode(creature(...FULL), version, 6), imports = /\(import (.*?)\):/.exec(said)![1].split(' and ').map((name) => `import ${name};`).join('\n');
		const files = {
			...stubs(version),
			'FoxEntity.java': `${imports}\npublic class FoxEntity {\n${codeOf(creature(...FULL), version)}\n}`.replace('@Override\npublic void', 'public void').replace('@Override\npublic double', 'public double'),
			'Main.java': `${imports}
public class Main {
	static AnimationController<FoxEntity> c;
	static void at(String playing, AnimationController.State state, boolean moves) { AnimationState<FoxEntity> s = new AnimationState<>(); s.c = c; s.moves = moves; c.playing = playing; c.state = state; c.blend = -1; c.handler.handle(s); System.out.println((c.raw == null ? "-" : String.join(">", c.raw.all)) + " " + c.blend); }
	@SuppressWarnings("unchecked") public static void main(String[] a) {
		var reg = new AnimatableManager.ControllerRegistrar(); new FoxEntity().registerControllers(reg); c = (AnimationController<FoxEntity>) reg.one;
		var T = AnimationController.State.TRANSITIONING; var R = AnimationController.State.RUNNING;
		at(null, AnimationController.State.STOPPED, false); at("misc.idle", R, false); at("misc.idle", R, true);
		at("move.walk_start", T, true); at("move.walk_start", R, true); at("move.walk", T, true); at("move.walk", R, true);
		at("move.walk", R, false); at("move.walk_stop", T, false); at("move.walk_stop", R, false); at("misc.idle", T, false); at("misc.idle", R, false);
		c.raw = c.triggers.get("bite"); c.triggered = true; at("attack.bite", T, true); c.triggered = false; at("attack.bite", AnimationController.State.STOPPED, false);
		c.raw = c.triggers.get("bite"); at("attack.bite", AnimationController.State.STOPPED, true); System.out.println(c.receives);
	}
}`,
		};
		const folder = join(work, version), paths = Object.entries(files).map(([path, text]) => {
			mkdirSync(dirname(join(folder, path)), { recursive: true });
			writeFileSync(join(folder, path), text);
			return join(folder, path);
		});
		expect(await run('javac', ['-encoding', 'UTF-8', '-nowarn', '-d', join(folder, 'out'), ...paths])).not.toContain('error');
		const START = 'move.walk_start>move.walk', STOP = 'move.walk_stop>misc.idle';
		expect((await run('java', ['-cp', join(folder, 'out'), 'Main'])).trim().split(/\r?\n/)).toEqual([
			'misc.idle 6', 'misc.idle 6', `${START} 6`,
			`${START} 6`, `${START} 0`, `${START} 0`, `${START} 6`,
			`${STOP} 6`, `${STOP} 6`, `${STOP} 0`, `${STOP} 0`, `${STOP} 6`,
			'attack.bite 6', 'misc.idle 6', 'move.walk 6', 'true',
		]);
	}, 60_000);
});
