import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readSkeletonJson,
  writeSkeletonJson,
  NIKKE_ANIMATION_NAMES,
  NikkeController,
  applyNikkePreset,
  nikkeVisemeForChar,
} from '../src/core/index.js';

function makeNikkeSkeleton() {
  const json = {
    skeleton: { spine: '4.3.00', width: 864, height: 1152 },
    bones: [
      { name: 'root' },
      { name: 'hips', parent: 'root', y: 427 },
      { name: 'skirt_l', parent: 'hips', x: -90, y: -65 },
      { name: 'skirt_r', parent: 'hips', x: 90, y: -65 },
      { name: 'spine', parent: 'hips', y: 110 },
      { name: 'chest', parent: 'spine', y: 145 },
      { name: 'bust_l', parent: 'chest', x: -60, y: -15 },
      { name: 'bust_r', parent: 'chest', x: 40, y: -15 },
      { name: 'head', parent: 'chest', y: 230 },
      { name: 'bangs', parent: 'head', y: 75 },
      { name: 'ponytail_1', parent: 'head', x: 75, y: 115 },
      { name: 'ponytail_2', parent: 'ponytail_1', x: 95, y: -210 },
      // Unified Back-View Megaphone Combat bones
      { name: 'bf_hips', parent: 'root', x: 75, y: 387 },
      { name: 'bf_glute_l', parent: 'bf_hips', x: -70, y: -115 },
      { name: 'bf_glute_r', parent: 'bf_hips', x: 110, y: -120 },
      { name: 'bf_skirt_l', parent: 'bf_hips', x: -130, y: -110 },
      { name: 'bf_skirt_r', parent: 'bf_hips', x: 170, y: -155 },
      { name: 'bf_torso', parent: 'bf_hips', x: -20, y: 250 },
      { name: 'bf_head', parent: 'bf_torso', x: -55, y: 255 },
      { name: 'bf_ponytail_1', parent: 'bf_head', x: 150, y: 80 },
      { name: 'bf_ponytail_2', parent: 'bf_ponytail_1', x: 130, y: -300 },
      { name: 'bf_weapon', parent: 'bf_torso', x: -260, y: 85 },
    ],
    slots: [
      { name: 'ponytail_back', bone: 'root', attachment: 'ponytail_back' },
      { name: 'body', bone: 'root', attachment: 'body' },
      { name: 'face_expr', bone: 'head', attachment: null },
      { name: 'mouth_viseme', bone: 'head', attachment: null },
      { name: 'burst_fx', bone: 'chest', attachment: 'burst_fx', blend: 'additive' },
      { name: 'think_dot_1', bone: 'head', attachment: 'think_dot', color: 'ffffff00' },
      { name: 'think_dot_2', bone: 'head', attachment: 'think_dot', color: 'ffffff00' },
      { name: 'back_body', bone: 'root', attachment: 'back_body', color: 'ffffff00' },
      { name: 'bf_mouth_viseme', bone: 'bf_head', attachment: null, color: 'ffffff00' },
      { name: 'bf_face_expr', bone: 'bf_head', attachment: null, color: 'ffffff00' },
      { name: 'back_sonic_fx', bone: 'bf_weapon', attachment: 'sonic_fx', blend: 'additive', color: 'ffffff00' },
      { name: 'reload_fx', bone: 'bf_weapon', attachment: 'burst_fx', blend: 'additive', color: 'ffffff00' },
    ],
    skins: [
      {
        name: 'default',
        attachments: {
          ponytail_back: { ponytail_back: { width: 300, height: 500 } },
          body: { body: { width: 864, height: 1152 } },
          face_expr: { face_blink: { width: 168, height: 145 }, face_happy: { width: 168, height: 145 }, face_wink: { width: 168, height: 145 } },
          mouth_viseme: { mouth_e: { width: 74, height: 58 }, mouth_a: { width: 74, height: 58 }, mouth_o: { width: 74, height: 58 } },
          burst_fx: { burst_fx: { width: 384, height: 384 } },
          back_body: { back_body: { width: 864, height: 1152 } },
          think_dot_1: { think_dot: { width: 28, height: 28 } },
          think_dot_2: { think_dot: { width: 40, height: 40 } },
          bf_mouth_viseme: { bm_e: { width: 48, height: 44 }, bm_a: { width: 48, height: 44 }, bm_o: { width: 48, height: 44 } },
          bf_face_expr: { bk_blink: { width: 90, height: 72 } },
          back_sonic_fx: { sonic_fx: { width: 384, height: 384 } },
          reload_fx: { burst_fx: { width: 384, height: 384 } },
        },
      },
    ],
    animations: {},
  };
  return readSkeletonJson(json, 'rally').skeleton;
}

function load() {
  const sk = makeNikkeSkeleton();
  applyNikkePreset(sk);
  const { json } = writeSkeletonJson(sk, { version: '4.3' });
  const reloaded = readSkeletonJson(json, 'rally').skeleton;
  const slot = (name) => reloaded.slots.findIndex((s) => s.name === name);
  const ctrl = new NikkeController(reloaded);
  const run = (seconds, opts) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) ctrl.update(1 / 60, opts);
    return ctrl.pose;
  };
  return { sk: reloaded, ctrl, slot, run };
}

test('the preset exports the whole animation set', () => {
  const { sk } = load();
  assert.deepEqual(
    sk.animations.map((a) => a.name).filter((n) => n !== '_blink_loop').sort(),
    [...NIKKE_ANIMATION_NAMES].sort(),
  );
});

test('changing view never shows both drawings: it swaps under a white-out', () => {
  const { ctrl, slot, run } = load();
  run(0.1);
  const body = slot('body');
  const back = slot('back_body');
  ctrl.play('aim');
  let swappedAtFlash = 0;
  for (let i = 0; i < 30; i++) {
    const before = ctrl.stance;
    const pose = ctrl.update(1 / 60);
    const a = pose.color[body][3];
    const b = pose.color[back][3];
    assert.ok((a > 0.99 && b < 0.01) || (a < 0.01 && b > 0.99), `both views visible: ${a} ${b}`);
    if (ctrl.stance !== before) swappedAtFlash = ctrl.flash;
  }
  assert.equal(ctrl.stance, 'back');
  assert.ok(swappedAtFlash > 0.8, `swap not covered, flash ${swappedAtFlash}`);
  assert.equal(ctrl.flash, 0);
});

test('reload keeps the aim drawing, shuts her eyes and returns to aim', () => {
  const { ctrl, slot, run, sk } = load();
  ctrl.play('aim');
  run(1);
  const weapon = sk.bones.findIndex((b) => b.name === 'bf_weapon');
  const rest = ctrl.pose.local[weapon].rotation;
  ctrl.play('reload');
  const mid = run(0.8);
  assert.equal(ctrl.stance, 'back');
  assert.ok(mid.color[slot('back_body')][3] > 0.99);
  assert.ok(mid.local[weapon].rotation - rest > 20, 'megaphone should be lowered');
  assert.equal(mid.attachment[slot('bf_face_expr')], 'bk_blink');
  run(1.8);
  assert.equal(ctrl.currentAnim, 'aim');
});

test('expression changes hide behind a blink, and lip-sync drives both views', () => {
  const { ctrl, slot, run } = load();
  run(0.5);
  ctrl.play('wink');
  assert.equal(run(0.03).attachment[slot('face_expr')], 'face_blink');
  assert.equal(run(0.2).attachment[slot('face_expr')], 'face_wink');
  run(2);
  assert.equal(ctrl.currentAnim, 'idle');
  ctrl.play('shoot');
  assert.equal(run(0.6, { lipSync: 'mouth_a', lookX: 0.4, lookY: 0.2 }).attachment[slot('bf_mouth_viseme')], 'bm_a');
  assert.equal(nikkeVisemeForChar('o'), 'mouth_o');
});

test('thinking loops with dots that appear one by one and leave with the next animation', () => {
  const { ctrl, slot, run } = load();
  const alpha = (pose, name) => pose.color[slot(name)][3];
  run(0.2);
  ctrl.play('think');
  const early = run(0.45);
  assert.ok(alpha(early, 'think_dot_1') > 0.9);
  assert.ok(alpha(early, 'think_dot_2') < 0.1);
  assert.ok(alpha(run(0.7), 'think_dot_2') > 0.9);
  run(6);
  assert.equal(ctrl.currentAnim, 'think');
  ctrl.play('talk');
  const talking = run(0.5);
  assert.equal(alpha(talking, 'think_dot_1'), 0);
  assert.equal(alpha(talking, 'think_dot_2'), 0);
});
