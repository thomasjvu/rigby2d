// SPDX-License-Identifier: MIT OR Apache-2.0
// NIKKE-style animation set for two-view character rigs (standing lobby + back-view aim):
//  - the two views are different drawings, so they are never crossfaded: a short white-out
//    swaps them (as the game cuts between its standing and combat skeletons)
//  - changes within a view inertialize (no averaging of two poses)
//  - expression changes happen behind a blink
//  - hair, skirt and soft body move by physics constraints, not keyframes
//
// Bone and slot names are the contract: any rig that follows them gets the whole set.

import { Animation, setKey } from './animation.js';
import { EASE_IN, EASE_IN_OUT, EASE_OUT } from './curve.js';
import { addConstraint, listConstraints } from './constraintdata.js';
import { invalidateConstraints } from './constraints.js';
import { Pose } from './pose.js';
import { Inertia, PoseFrame } from './posemix.js';
import { AnimationState } from './state.js';

export const NIKKE_ANIMATION_NAMES = [
  'idle',
  'talk',
  'aim',
  'shoot',
  'reload',
  'burst',
  'happy',
  'wink',
  'think',
];

export const NIKKE_VISEMES = [null, 'mouth_e', 'mouth_a', 'mouth_o'];
export const NIKKE_LOOPING_ANIMS = new Set(['idle', 'talk', 'aim', 'shoot', 'happy', 'think']);
export const NIKKE_BACK_ANIMS = new Set(['aim', 'shoot', 'reload']);

// Asymmetric bezier curves for breathing and follow-through
const BREATH_IN = Object.freeze({ bezier: Object.freeze([0.38, 0.0, 0.42, 1.0]) });
const BREATH_OUT = Object.freeze({ bezier: Object.freeze([0.45, 0.0, 0.55, 1.0]) });
const SNAP_OUT = Object.freeze({ bezier: Object.freeze([0.16, 1.0, 0.30, 1.0]) });
const SETTLE = Object.freeze({ bezier: Object.freeze([0.32, 0.0, 0.48, 1.0]) });

const ROLE_PATTERNS = {
  hips: /^(hips|pelvis|waist|body_root)$/i,
  spine: /^(spine\d*|lower_body|mid_torso)$/i,
  torso: /^(torso|chest|upper_body|body)$/i,
  bust: /^(bust(_?[lr])?|chest_soft(_?[lr])?)$/i,
  neck: /^(neck)$/i,
  head: /^(head|face)$/i,
  bangs: /^(bangs(_?[lcr])?|front_?hair(_?[lcr])?|hair_?front)$/i,
  sideHair: /^(side_?hair(_?[lr])?|sidehair(_?[lr])?|hair_?[lr]|ahoge)$/i,
  // Matches BOTH legacy `ponytail_1..5` AND true strand-by-strand `pt_outer_1..3`, `pt_mid_1..3`, `pt_inner_1..3`
  hair: /^(ponytail(_?\d+)?|pt_(outer|mid|inner|lock\d*)_?\d*|twintail(_?\d+)?|locks|back_?hair)$/i,
  skirt: /^(skirt(_?[lcr])?|hem|pleat)$/i,
  cloth: /^(scarf|cape|cloak|ribbon|coat|tail|strap)$/i,
  armL: /^(shoulder_?l|arm_?l|left_?arm|l_?arm|forearm_?l|hand_?l)$/i,
  armR: /^(shoulder_?r|arm_?r|right_?arm|r_?arm|forearm_?r|hand_?r)$/i,
  weapon: /^(weapon|gun|rifle|sniper|cannon|sword|blade|megaphone|prop_?megaphone|prop)$/i,

  // Unified Back-View Combat bones
  bfHips: /^bf_hips$/i,
  bfGlute: /^bf_glute(_?[lr])?$/i,
  bfSkirt: /^bf_skirt(_?[lcr])?$/i,
  bfTorso: /^bf_torso$/i,
  bfHead: /^bf_head$/i,
  bfHair: /^(bf_ponytail(_?\d+)?|bf_pt_(outer|mid|inner|lock\d*)_?\d*|bf_ahoge|bf_bangs(_?[lr])?)$/i,
  bfWeapon: /^bf_weapon$/i,
};

function findBonesByRole(skeleton) {
  const roles = {};
  for (const k of Object.keys(ROLE_PATTERNS)) roles[k] = [];
  for (let i = 0; i < skeleton.bones.length; i++) {
    const name = skeleton.bones[i].name;
    for (const [role, re] of Object.entries(ROLE_PATTERNS)) {
      if (re.test(name)) roles[role].push(i);
    }
  }
  return roles;
}

function findSlotsByRole(skeleton) {
  const out = { standing: [], back: [], face: [], backFace: [], mouth: [], backMouth: [], burstFx: [], sonicFx: [], reloadFx: [], thinkFx: [] };
  const kinds = [
    ['face', /^(face_?expr|expression|face_?overlay|eyes_?expr)$/i],
    ['backFace', /^(bf_face_?expr|back_?face)$/i],
    ['backMouth', /^(bf_mouth_?viseme|back_?mouth)$/i],
    ['mouth', /^(mouth_?viseme|mouth|lipsync)$/i],
    ['sonicFx', /^(back_?sonic_?fx|back_?muzzle_?fx|sonic_?fx|muzzle_?fx)$/i],
    ['reloadFx', /^reload_?fx$/i],
    ['thinkFx', /^think_/i],
    ['burstFx', /(burst_?fx|sparkle|aura)/i],
    ['back', /^(back_?(body|fire|combat|arm|head|torso|skirt|legs|shirt|neck|bangs|ponytail|pt_|hair)|bk_)/i],
    ['standing', /^(st_|body|ponytail_?back|pt_|arm_?megaphone|arm_|hair|bangs|head|neck|torso|shirt|skirt|legs|portrait)/i],
  ];
  skeleton.slots.forEach((slot, index) => {
    const kind = kinds.find(([, re]) => re.test(slot.name));
    if (kind) out[kind[0]].push({ index, slot });
  });
  return out;
}

function hasAttachment(slot, name) {
  return slot.attachments?.some((a) => a.name === name);
}

function pickAttachment(slot, candidates) {
  for (const c of candidates) {
    if (c === null) return null;
    if (hasAttachment(slot, c)) return c;
  }
  return slot.attachment ?? null;
}

function addKeys(anim, boneIndex, channel, frames, defaultCurve = EASE_IN_OUT) {
  const tl = anim.boneTimelineMut(boneIndex);
  for (const frame of frames) {
    const [time, value, curve] = frame;
    setKey(tl[channel], time, value, curve ?? defaultCurve);
  }
}

function addSlotAttachments(anim, slotIndex, frames) {
  const tl = anim.slotTimelineMut(slotIndex);
  for (const [time, attachmentName] of frames) {
    setKey(tl.attachment, time, attachmentName);
  }
}

function addSlotAlpha(anim, slotIndex, frames, defaultCurve = EASE_IN_OUT) {
  const tl = anim.slotTimelineMut(slotIndex);
  for (const [time, alpha, curve] of frames) {
    setKey(tl.alpha, time, alpha, curve ?? defaultCurve);
  }
}

/**
 * Pure 2-extrema liquid Bezier loop: ZERO intermediate velocity stops!
 * Transitions smoothly from `low` -> `high` at `peakTime`, then smoothly back to `low` at `duration`.
 * Supports phase shifting cleanly without introducing stutter keyframes.
 */
function addCycle(anim, boneIndex, channel, duration, low, high, peakTime = duration * 0.44) {
  addKeys(anim, boneIndex, channel, [
    [0.0, low, BREATH_IN],
    [peakTime, high, BREATH_OUT],
    [duration, low, BREATH_IN],
  ]);
}

/**
 * Phase-lagged smooth 2-extrema loop for secondary follow-through (head, shoulders, bust).
 */
function addLaggedCycle(anim, boneIndex, channel, duration, low, high, lag = 0.25) {
  const mid = (low + high) * 0.5;
  const amp = (high - low) * 0.5;
  const tPeak = duration * 0.44 + lag;
  const tVal0 = mid - amp * Math.cos((lag / duration) * Math.PI * 2);
  addKeys(anim, boneIndex, channel, [
    [0.0, tVal0, BREATH_IN],
    [tPeak, high, BREATH_OUT],
    [duration - lag * 0.6, low, BREATH_IN],
    [duration, tVal0, BREATH_IN],
  ]);
}

function applyStanceAlpha(anim, slots, view, duration) {
  if (slots.back.length === 0) return;
  const setAlphaGroup = (group, visible) => {
    const a = visible ? 1 : 0;
    for (const { index } of group) addSlotAlpha(anim, index, [[0, a], [duration, a]]);
  };
  const back = view === 'back';
  setAlphaGroup([...slots.standing, ...slots.face, ...slots.mouth], !back);
  setAlphaGroup([...slots.back, ...slots.backFace, ...slots.backMouth], back);
  if (!back) setAlphaGroup([...slots.sonicFx, ...slots.reloadFx], false);
}

function hideBurstFx(anim, slots, duration) {
  for (const { index } of slots.burstFx) addSlotAlpha(anim, index, [[0, 0], [duration, 0]]);
}

/** Eyelid keys for both views: `times` are [start, end] pairs of closed eyes. */
function addBlinks(anim, slots, times, duration) {
  for (const { index, slot } of [...slots.face, ...slots.backFace]) {
    const blink = pickAttachment(slot, ['face_blink', 'bk_blink', 'blink', null]);
    if (!blink) continue;
    const frames = [[0, null]];
    for (const [from, to] of times) frames.push([from, blink], [to, null]);
    frames.push([duration, null]);
    addSlotAttachments(anim, index, frames);
  }
}

/** Track 2: blinks that keep their own rhythm across the base animations. */
function buildBlinkLoop(slots) {
  const d = 4.8;
  const anim = new Animation('_blink_loop', d);
  addBlinks(anim, slots, [[2.2, 2.32], [4.18, 4.28], [4.44, 4.54]], d);
  return anim;
}

/**
 * Standing Base Loop (`idle`) — Liquid 4.2s Shift-Up NIKKE lobby breathing.
 * - ZERO pelvis sideways sliding, ZERO leg movement, ZERO rubber hair keyframing!
 * - Individual hair strands react purely via VRM-style SpringBone physics to chest/head motion!
 */
function buildIdle(roles, slots) {
  const d = 4.2;
  const anim = new Animation('idle', d);
  applyStanceAlpha(anim, slots, 'standing', d);
  hideBurstFx(anim, slots, d);

  // Subtle ribcage breath (inhale 0 -> 1.80s, relaxed exhale 1.80s -> 4.2s)
  for (const b of roles.spine) {
    addCycle(anim, b, 'translateY', d, 0.0, 1.2, 1.80);
  }
  for (const b of roles.torso) {
    addCycle(anim, b, 'translateY', d, 0.0, 2.2, 1.85);
    addCycle(anim, b, 'scaleY', d, 1.0, 1.008, 1.85);
    addCycle(anim, b, 'scaleX', d, 1.0, 1.004, 1.85);
    addLaggedCycle(anim, b, 'rotate', d, -0.35, 0.35, 0.35);
  }
  // Delayed soft-body bust settle (+0.24s organic lag)
  roles.bust.forEach((b, idx) => {
    addLaggedCycle(anim, b, 'translateY', d, -0.3, 1.5, 0.24 + idx * 0.04);
  });
  // Gentle head micro-tilt phase-offset from chest breath (triggers silky VRM-style hair physics!)
  for (const b of roles.neck) {
    addLaggedCycle(anim, b, 'rotate', d, -0.35, 0.35, 0.30);
  }
  for (const b of roles.head) {
    addLaggedCycle(anim, b, 'rotate', d, -0.95, 0.95, 0.42);
    addLaggedCycle(anim, b, 'translateY', d, 0.0, 0.8, 0.22);
  }
  // Separated floating megaphone arm breathes gently from the shoulder
  roles.armL.forEach((b, idx) => {
    addLaggedCycle(anim, b, 'rotate', d, -0.65 - idx * 0.2, 0.65 + idx * 0.2, 0.28);
  });
  for (const b of roles.weapon) {
    addLaggedCycle(anim, b, 'rotate', d, -0.9, 0.9, 0.38);
  }
  // Delicate skirt hem breath settle only (zero hip stretch!)
  roles.skirt.forEach((b, idx) => {
    addLaggedCycle(anim, b, 'rotate', d, -0.35, 0.35, 0.30 + idx * 0.08);
  });

  // Blink for plain playback; NikkeController's track 2 takes over the eyes.
  addBlinks(anim, slots, [[2.2, 2.32]], d);
  for (const { index } of slots.mouth) addSlotAttachments(anim, index, [[0, null]]);
  return anim;
}

/**
 * Standing Talk — Cohesive conversational cadence rooted in the exact same neutral pose as `idle`.
 */
function buildTalk(roles, slots) {
  const d = 2.4;
  const anim = new Animation('talk', d);
  applyStanceAlpha(anim, slots, 'standing', d);
  hideBurstFx(anim, slots, d);

  for (const b of roles.torso) {
    addCycle(anim, b, 'translateY', d, 0.0, 2.2, 1.05);
    addCycle(anim, b, 'scaleY', d, 1.0, 1.008, 1.05);
    addLaggedCycle(anim, b, 'rotate', d, -0.9, 0.9, 0.25);
  }
  roles.bust.forEach((b) => addLaggedCycle(anim, b, 'translateY', d, -0.3, 1.6, 0.20));
  for (const b of roles.head) {
    addCycle(anim, b, 'rotate', d, -1.8, 1.8, 1.10);
    addLaggedCycle(anim, b, 'translateY', d, 0.0, 1.1, 0.15);
  }
  roles.armL.forEach((b, idx) => addLaggedCycle(anim, b, 'rotate', d, -1.6 - idx * 0.4, 1.6 + idx * 0.4, 0.22));
  for (const b of roles.weapon) addLaggedCycle(anim, b, 'rotate', d, -2.0, 2.0, 0.30);

  addBlinks(anim, slots, [[1.72, 1.84]], d);
  for (const { index, slot } of slots.mouth) {
    const mE = pickAttachment(slot, ['mouth_e', 'mouth_a', null]);
    const mA = pickAttachment(slot, ['mouth_a', 'mouth_e', null]);
    const mO = pickAttachment(slot, ['mouth_o', 'mouth_a', mE]);
    addSlotAttachments(anim, index, [
      [0.0, mE], [0.16, mA], [0.32, mO], [0.48, mE], [0.64, null],
      [0.80, mA], [0.98, mE], [1.14, mO], [1.32, mA], [1.50, mE],
      [1.66, null], [1.82, mO], [2.00, mA], [2.18, mE], [d, null],
    ]);
  }
  return anim;
}

/**
 * Back-View Aim Base Loop — Weighty, focused 3.4s crouched combat breathing.
 * ZERO shirt shearing (`bf_torso` scaleY <= 1.006), ZERO leg warp!
 */
function buildAim(roles, slots) {
  const d = 3.4;
  const anim = new Animation('aim', d);
  const useBack = slots.back.length > 0;
  applyStanceAlpha(anim, slots, useBack ? 'back' : 'standing', d);
  hideBurstFx(anim, slots, d);

  if (useBack) {
    for (const b of roles.bfHips) {
      addCycle(anim, b, 'translateY', d, 0.0, 1.4, 1.45);
    }
    for (const b of roles.bfGlute) {
      addLaggedCycle(anim, b, 'translateY', d, -0.2, 1.0, 0.22);
    }
    roles.bfSkirt.forEach((b, idx) => {
      addLaggedCycle(anim, b, 'rotate', d, -0.45, 0.45, 0.25 + idx * 0.08);
    });
    for (const b of roles.bfTorso) {
      addCycle(anim, b, 'translateY', d, 0.0, 1.8, 1.50);
      addCycle(anim, b, 'scaleY', d, 1.0, 1.006, 1.50);
      addLaggedCycle(anim, b, 'rotate', d, -0.5, 0.5, 0.30);
    }
    for (const b of roles.bfHead) {
      addLaggedCycle(anim, b, 'rotate', d, -0.8, 0.8, 0.38);
    }
    // Floating arm+megaphone breathes gently right at her lips!
    for (const b of roles.bfWeapon) {
      addLaggedCycle(anim, b, 'translateY', d, -0.4, 1.4, 0.25);
      addLaggedCycle(anim, b, 'rotate', d, -0.7, 0.7, 0.32);
    }
    for (const { index } of [...slots.backMouth, ...slots.backFace]) addSlotAttachments(anim, index, [[0, null]]);
    for (const { index } of [...slots.sonicFx, ...slots.reloadFx]) {
      addSlotAlpha(anim, index, [[0, 0], [d, 0]]);
    }
    return anim;
  }

  for (const b of roles.torso) addCycle(anim, b, 'rotate', d, -1.5, -0.5, 1.5);
  return anim;
}

/**
 * Back-View Megaphone Cheer Fire (`shoot`) — Tight, punchy 0.44s NIKKE rhythmic pulse!
 * Restrained torso (zero white-shirt distortion!), crisp recoil strictly on floating `bf_weapon`,
 * subtle NIKKE skirt/glute follow-through, and clean native mouth visemes!
 */
function buildShoot(roles, slots) {
  const d = 0.44;
  const anim = new Animation('shoot', d);
  const useBack = slots.back.length > 0;
  applyStanceAlpha(anim, slots, useBack ? 'back' : 'standing', d);
  hideBurstFx(anim, slots, d);

  if (useBack) {
    for (const b of roles.bfHips) {
      addKeys(anim, b, 'translateY', [
        [0.0, 0.0, SNAP_OUT], [0.08, -1.6, SETTLE], [0.24, 1.2, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
    }
    roles.bfGlute.forEach((b, idx) => {
      const sign = idx % 2 === 0 ? -1 : 1;
      addKeys(anim, b, 'translateY', [
        [0.0, 0.0, SNAP_OUT], [0.10, -2.8, SETTLE], [0.24, 2.0, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
      addKeys(anim, b, 'translateX', [
        [0.0, 0.0, SNAP_OUT], [0.10, 1.2 * sign, SETTLE], [0.26, -0.8 * sign, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
    });
    roles.bfSkirt.forEach((b, idx) => {
      const dir = idx === 0 ? -1 : 1;
      addKeys(anim, b, 'rotate', [
        [0.0, 0.0, SNAP_OUT], [0.11, 2.2 * dir, SETTLE], [0.28, -1.0 * dir, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
    });
    // Restrained chest expansion (zero shirt pinch/stretch!)
    for (const b of roles.bfTorso) {
      addKeys(anim, b, 'rotate', [
        [0.0, 0.0, SNAP_OUT], [0.08, -1.8, SETTLE], [0.26, 0.6, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
      addKeys(anim, b, 'translateY', [
        [0.0, 0.0, SNAP_OUT], [0.08, 2.6, SETTLE], [0.26, -0.4, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
      addKeys(anim, b, 'scaleY', [
        [0.0, 1.0, SNAP_OUT], [0.08, 1.012, SETTLE], [0.26, 0.998, EASE_IN_OUT], [d, 1.0, EASE_IN_OUT],
      ]);
    }
    for (const b of roles.bfHead) {
      addKeys(anim, b, 'rotate', [
        [0.0, 0.0, SNAP_OUT], [0.09, 2.2, SETTLE], [0.27, -0.5, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
    }
    // Crisp recoil on the SEPARATED floating arm+megaphone layer!
    for (const b of roles.bfWeapon) {
      addKeys(anim, b, 'translateY', [
        [0.0, 0.0, SNAP_OUT], [0.07, 4.0, SETTLE], [0.24, -1.0, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
      addKeys(anim, b, 'translateX', [
        [0.0, 0.0, SNAP_OUT], [0.07, 3.2, SETTLE], [0.24, -0.8, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
      addKeys(anim, b, 'rotate', [
        [0.0, 0.0, SNAP_OUT], [0.07, -3.2, SETTLE], [0.24, 0.9, EASE_IN_OUT], [d, 0.0, EASE_IN_OUT],
      ]);
    }
    for (const { index, slot } of slots.backMouth) {
      const bmA = pickAttachment(slot, ['bm_a', 'bm_o', 'bm_e', null]);
      const bmO = pickAttachment(slot, ['bm_o', 'bm_a', null]);
      const bmE = pickAttachment(slot, ['bm_e', 'bm_a', null]);
      addSlotAttachments(anim, index, [[0.0, bmA], [0.14, bmO], [0.26, bmE], [0.35, bmO]]);
    }
    for (const { index } of slots.backFace) {
      addSlotAttachments(anim, index, [[0, null]]);
    }
    for (const { index } of slots.sonicFx) {
      addSlotAlpha(anim, index, [
        [0.0, 0.95, SNAP_OUT], [0.07, 1.0, EASE_OUT], [0.28, 0.18, EASE_IN], [0.39, 0.0, EASE_IN], [d, 0.0],
      ]);
    }
    for (const { index } of slots.reloadFx) addSlotAlpha(anim, index, [[0, 0], [d, 0]]);
    return anim;
  }

  for (const b of roles.torso) addKeys(anim, b, 'rotate', [[0, -1], [0.08, -3.5], [d, -1]]);
  return anim;
}

/**
 * Back-view reload, built from the aim drawing so nothing changes style: she ducks, lowers the
 * megaphone, catches her breath with eyes shut, then snaps back up to the aim pose.
 */
function buildReload(roles, slots) {
  const d = 1.9;
  const anim = new Animation('reload', d);
  const useBack = slots.back.length > 0;
  applyStanceAlpha(anim, slots, useBack ? 'back' : 'standing', d);
  hideBurstFx(anim, slots, d);
  if (!useBack) {
    for (const b of roles.torso) addKeys(anim, b, 'scaleY', [[0, 1], [0.9, 1.02], [d, 1]]);
    return anim;
  }
  for (const b of roles.bfWeapon) {
    addKeys(anim, b, 'rotate', [
      [0, 0, EASE_IN_OUT], [0.12, -5, SNAP_OUT], [0.46, 38, SETTLE], [1.22, 34, EASE_IN_OUT],
      [1.34, 40, SNAP_OUT], [1.62, -4, SETTLE], [d, 0],
    ]);
    addKeys(anim, b, 'translateY', [[0, 0, SNAP_OUT], [0.46, -6, SETTLE], [1.34, -8, SNAP_OUT], [1.62, 2, SETTLE], [d, 0]]);
  }
  for (const b of roles.bfHips) {
    addKeys(anim, b, 'translateY', [[0, 0, SNAP_OUT], [0.42, -9, SETTLE], [1.34, -7, SNAP_OUT], [1.64, 1.5, SETTLE], [d, 0]]);
  }
  for (const b of roles.bfTorso) {
    addKeys(anim, b, 'rotate', [[0, 0, SNAP_OUT], [0.44, 4, SETTLE], [0.9, 3, EASE_IN_OUT], [1.34, 4, SNAP_OUT], [1.64, -1, SETTLE], [d, 0]]);
    addKeys(anim, b, 'scaleY', [[0, 1], [0.42, 0.99, BREATH_IN], [0.72, 1.012, BREATH_OUT], [1.0, 0.992, BREATH_IN], [1.28, 1.01, BREATH_OUT], [d, 1]]);
  }
  for (const b of roles.bfHead) {
    addKeys(anim, b, 'rotate', [[0, 0, SNAP_OUT], [0.5, 7, SETTLE], [1.0, 5, EASE_IN_OUT], [1.34, 7, SNAP_OUT], [1.66, -3, SETTLE], [d, 0]]);
  }
  addBlinks(anim, slots, [[0.2, 1.36]], d);
  for (const { index, slot } of slots.backMouth) {
    const ready = pickAttachment(slot, ['bm_o', 'bm_a', null]);
    addSlotAttachments(anim, index, [[0, null], [1.56, ready], [1.82, null]]);
  }
  for (const { index } of slots.sonicFx) addSlotAlpha(anim, index, [[0, 0], [d, 0]]);
  for (const { index } of slots.reloadFx) {
    addSlotAlpha(anim, index, [[0, 0], [1.36, 0, EASE_OUT], [1.56, 0.9, EASE_IN_OUT], [d, 0]]);
  }
  return anim;
}

function buildBurst(roles, slots) {
  const d = 1.9;
  const anim = new Animation('burst', d);
  applyStanceAlpha(anim, slots, 'standing', d);

  for (const b of roles.torso) {
    addKeys(anim, b, 'translateY', [
      [0.0, 0.0, EASE_IN], [0.26, -2.5, EASE_IN], [0.60, 4.5, SNAP_OUT], [1.35, 2.5, SETTLE], [d, 0.0, SETTLE],
    ]);
    addKeys(anim, b, 'rotate', [
      [0.0, 0.0, EASE_IN], [0.26, -2.8, EASE_IN], [0.60, 3.6, SNAP_OUT], [1.35, 1.6, SETTLE], [d, 0.0, SETTLE],
    ]);
    addKeys(anim, b, 'scaleY', [
      [0.0, 1.0, EASE_IN], [0.26, 0.99, EASE_IN], [0.60, 1.018, SNAP_OUT], [d, 1.0, SETTLE],
    ]);
  }
  roles.bust.forEach((b) => {
    addKeys(anim, b, 'translateY', [
      [0.0, 0.0, EASE_IN], [0.28, -3.0, EASE_IN], [0.64, 4.2, SNAP_OUT], [1.05, -1.2, SETTLE], [d, 0.0, SETTLE],
    ]);
  });
  for (const b of roles.head) {
    addKeys(anim, b, 'rotate', [
      [0.0, 0.0, EASE_IN], [0.28, -3.2, EASE_IN], [0.62, 3.8, SNAP_OUT], [1.35, 1.5, SETTLE], [d, 0.0, SETTLE],
    ]);
  }
  roles.armL.forEach((b, idx) => {
    addKeys(anim, b, 'rotate', [
      [0.0, 0.0, EASE_IN], [0.26, -5.0, EASE_IN], [0.60, 11.0 + idx * 2.0, SNAP_OUT], [1.35, 6.0, SETTLE], [d, 0.0, SETTLE],
    ]);
  });
  for (const { index, slot } of slots.face) {
    const happy = pickAttachment(slot, ['face_happy', 'happy', null]);
    const blink = pickAttachment(slot, ['face_blink', 'blink', null]);
    addSlotAttachments(anim, index, [[0, null], [0.48, blink], [0.58, happy], [1.64, blink], [1.74, null]]);
  }
  for (const { index, slot } of slots.mouth) {
    const mA = pickAttachment(slot, ['mouth_a', 'mouth_o', null]);
    const happy = pickAttachment(slot, ['mouth_happy', mA]);
    addSlotAttachments(anim, index, [[0, null], [0.26, mA], [0.58, happy], [1.64, null]]);
  }
  for (const { index } of slots.burstFx) {
    addSlotAlpha(anim, index, [
      [0.0, 0.0], [0.26, 0.25, EASE_IN], [0.56, 1.0, EASE_OUT], [1.32, 0.78, EASE_IN_OUT], [d, 0.0, EASE_IN],
    ]);
  }
  return anim;
}

function buildHappy(roles, slots) {
  const d = 2.4;
  const anim = new Animation('happy', d);
  applyStanceAlpha(anim, slots, 'standing', d);
  hideBurstFx(anim, slots, d);

  for (const b of roles.torso) {
    addCycle(anim, b, 'translateY', d, 0.0, 2.8, 1.05);
    addCycle(anim, b, 'scaleY', d, 1.0, 1.010, 1.05);
    addLaggedCycle(anim, b, 'rotate', d, -1.4, 1.4, 0.25);
  }
  roles.bust.forEach((b) => addLaggedCycle(anim, b, 'translateY', d, -0.4, 2.2, 0.22));
  for (const b of roles.head) {
    addCycle(anim, b, 'rotate', d, -2.4, 2.4, 1.15);
    addLaggedCycle(anim, b, 'translateY', d, 0.0, 1.2, 0.18);
  }
  roles.armL.forEach((b, idx) => addLaggedCycle(anim, b, 'rotate', d, -1.8 - idx * 0.4, 1.8 + idx * 0.4, 0.24));
  roles.skirt.forEach((b, idx) => addLaggedCycle(anim, b, 'rotate', d, -0.6, 0.6, 0.28 + idx * 0.06));
  for (const { index, slot } of slots.face) {
    const happy = pickAttachment(slot, ['face_happy', 'happy', 'face_wink', null]);
    addSlotAttachments(anim, index, [[0, happy]]);
  }
  for (const { index, slot } of slots.mouth) addSlotAttachments(anim, index, [[0, pickAttachment(slot, ['mouth_happy', null])]]);
  return anim;
}

function buildWink(roles, slots) {
  const d = 1.7;
  const anim = new Animation('wink', d);
  applyStanceAlpha(anim, slots, 'standing', d);
  hideBurstFx(anim, slots, d);

  for (const b of roles.torso) {
    addKeys(anim, b, 'rotate', [[0.0, 0.0, BREATH_IN], [0.46, 1.8, SNAP_OUT], [1.2, 1.4, SETTLE], [d, 0.0, SETTLE]]);
    addKeys(anim, b, 'translateY', [[0.0, 0.0, BREATH_IN], [0.46, 1.6, SNAP_OUT], [1.2, 1.2, SETTLE], [d, 0.0, SETTLE]]);
  }
  for (const b of roles.head) {
    addKeys(anim, b, 'rotate', [[0.0, 0.0, BREATH_IN], [0.40, -4.2, SNAP_OUT], [1.2, -3.4, SETTLE], [d, 0.0, SETTLE]]);
  }
  roles.armL.forEach((b) => {
    addKeys(anim, b, 'rotate', [[0.0, 0.0, BREATH_IN], [0.48, 2.4, SNAP_OUT], [1.2, 1.8, SETTLE], [d, 0.0, SETTLE]]);
  });
  for (const { index, slot } of slots.face) {
    addSlotAttachments(anim, index, [[0, pickAttachment(slot, ['face_wink', 'wink', 'face_happy', null])]]);
  }
  for (const { index, slot } of slots.mouth) addSlotAttachments(anim, index, [[0, pickAttachment(slot, ['mouth_smile', null])]]);
  return anim;
}

/**
 * Waiting for an answer: idle breathing with the head tilted, a long closed-eyes ponder, and
 * thought dots (`think_*` slots, in order from the head outwards) that appear one by one.
 */
function buildThink(roles, slots) {
  const d = 3.4;
  const anim = new Animation('think', d);
  applyStanceAlpha(anim, slots, 'standing', d);
  hideBurstFx(anim, slots, d);

  for (const b of roles.torso) {
    addCycle(anim, b, 'translateY', d, 0.0, 2.0, 1.5);
    addCycle(anim, b, 'scaleY', d, 1.0, 1.007, 1.5);
    addCycle(anim, b, 'rotate', d, -0.8, -1.4, 1.7);
  }
  roles.bust.forEach((b) => addLaggedCycle(anim, b, 'translateY', d, -0.2, 1.2, 0.24));
  for (const b of roles.head) addCycle(anim, b, 'rotate', d, -5.0, -6.8, 1.8);
  roles.armL.forEach((b, idx) => addLaggedCycle(anim, b, 'rotate', d, -0.6 - idx * 0.2, 0.6 + idx * 0.2, 0.28));
  for (const b of roles.weapon) addLaggedCycle(anim, b, 'rotate', d, -0.8, 0.8, 0.38);

  addBlinks(anim, slots, [[1.5, 2.5]], d);
  for (const { index } of slots.mouth) addSlotAttachments(anim, index, [[0, null]]);
  slots.thinkFx.forEach(({ index }, i) => {
    const from = 0.2 + i * 0.4;
    addSlotAlpha(anim, index, [[0, 0], [from, 0], [from + 0.25, 1, EASE_OUT], [2.9, 1], [d, 0, EASE_IN]]);
  });
  return anim;
}

/**
 * VRM-Style Strand-by-Strand SpringBone Physics!
 * Instead of rubber sine-wave keyframes, each individual hair strand has distinct stiffness,
 * damping, and mass so strands drift and settle past each other organically like real silk.
 */
export function applyNikkePhysics(skeleton) {
  const roles = findBonesByRole(skeleton);
  const existing = new Set(listConstraints(skeleton).map((c) => c.name));

  const ensurePhysics = (boneIdx, opts) => {
    const boneName = skeleton.bones[boneIdx]?.name;
    if (!boneName) return;
    const name = `nikke_phys_${boneName}`;
    if (existing.has(name)) return;
    existing.add(name);
    addConstraint(skeleton, {
      type: 'physics', name, bone: boneName, limit: 3000, fps: 60, mix: 1, ...opts,
    });
  };

  for (const b of roles.bust) {
    ensurePhysics(b, {
      x: 0.08, y: 0.36, rotate: 0.08,
      inertia: 0.36, strength: 165, damping: 0.66, mass: 0.78, gravity: 0.10,
    });
  }

  // Group hair bones by strand prefix (e.g., `pt_outer`, `pt_mid`, `pt_inner`, `ponytail`)
  const applyStrandGroup = (boneIndices) => {
    const groups = new Map();
    for (const b of boneIndices) {
      const bn = skeleton.bones[b].name;
      const m = bn.match(/^(.*?)_?(\d+)$/);
      const prefix = m ? m[1] : bn;
      const seg = m ? Number(m[2]) : 1;
      if (!groups.has(prefix)) groups.set(prefix, []);
      groups.get(prefix).push({ b, seg, name: bn });
    }

    let strandIdx = 0;
    for (const [, segs] of groups.entries()) {
      segs.sort((a, b) => a.seg - b.seg);
      // Distinct per-strand VRM SpringBone personality (outer wispy strands lighter, inner fuller heavier!)
      const strandStiffMod = 1.0 - (strandIdx % 3) * 0.16;
      const strandMassMod = 0.85 + (strandIdx % 3) * 0.18;
      const strandWind = 0.08 + (strandIdx % 3) * 0.05;
      segs.forEach(({ b }, idx) => {
        // Root segment (idx 0) of multi-segment chain stays welded to scrunchie/scalp!
        if (segs.length > 1 && idx === 0) return;
        const f = segs.length <= 1 ? 0.55 : idx / (segs.length - 1);
        ensurePhysics(b, {
          // A strand set shares one mesh, so keep the swing modest or the texture stretches.
          rotate: 0.12 + 0.2 * f,
          inertia: 0.16 + 0.14 * f,
          limit: 600,
          strength: Math.max(55, (140 - idx * 24) * strandStiffMod),
          damping: 0.76 - 0.08 * f,
          mass: (0.72 + 0.24 * f) * strandMassMod,
          wind: strandWind * (0.4 + 0.6 * f),
          gravity: 0.18,
        });
      });
      strandIdx++;
    }
  };

  applyStrandGroup(roles.hair);
  applyStrandGroup(roles.bfHair);

  for (const b of roles.bangs) {
    ensurePhysics(b, { rotate: 0.18, x: 0.02, inertia: 0.20, strength: 185, damping: 0.82, mass: 0.62 });
  }
  for (const b of roles.sideHair) {
    ensurePhysics(b, { rotate: 0.28, x: 0.02, inertia: 0.28, strength: 135, damping: 0.76, mass: 0.68, gravity: 0.16 });
  }
  for (const b of roles.skirt) {
    ensurePhysics(b, { x: 0.02, y: 0.02, rotate: 0.12, inertia: 0.22, strength: 185, damping: 0.84, mass: 0.72, gravity: 0.08 });
  }
  for (const b of roles.bfGlute) {
    ensurePhysics(b, { x: 0.12, y: 0.42, rotate: 0.10, inertia: 0.42, strength: 155, damping: 0.64, mass: 0.82, gravity: 0.12 });
  }
  for (const b of roles.bfSkirt) {
    ensurePhysics(b, { x: 0.06, y: 0.05, rotate: 0.18, inertia: 0.28, strength: 165, damping: 0.78, mass: 0.78 });
  }

  invalidateConstraints(skeleton);
  return skeleton;
}

export function generateNikkeAnimations(skeleton) {
  const roles = findBonesByRole(skeleton);
  const slots = findSlotsByRole(skeleton);
  return [
    buildIdle(roles, slots),
    buildTalk(roles, slots),
    buildAim(roles, slots),
    buildShoot(roles, slots),
    buildReload(roles, slots),
    buildBurst(roles, slots),
    buildHappy(roles, slots),
    buildWink(roles, slots),
    buildThink(roles, slots),
    buildBlinkLoop(slots),
  ];
}

export function applyNikkeAnimations(skeleton) {
  const generated = generateNikkeAnimations(skeleton);
  const byName = new Map(generated.map((a) => [a.name, a]));
  skeleton.animations = skeleton.animations.filter((a) => !byName.has(a.name));
  skeleton.animations.push(...generated);
  return skeleton;
}

export function applyNikkePreset(skeleton) {
  applyNikkePhysics(skeleton);
  applyNikkeAnimations(skeleton);
  return skeleton;
}

export function nikkeVisemeForChar(ch) {
  if (!ch) return null;
  const c = ch.toLowerCase();
  if ('aáàâä'.includes(c)) return 'mouth_a';
  if ('oóòôöuúùûüw'.includes(c)) return 'mouth_o';
  if ('eéèêëiíìîïycdghjklnqrstvxz'.includes(c)) return 'mouth_e';
  return null;
}

export function applyNikkeLipSync(skeleton, pose, levelOrViseme, time = 0) {
  const slots = findSlotsByRole(skeleton);
  let viseme = null;
  if (typeof levelOrViseme === 'string' || levelOrViseme === null) {
    viseme = levelOrViseme;
  } else {
    const v = Math.max(0, Math.min(1, Number(levelOrViseme) || 0));
    if (v < 0.09) viseme = null;
    else if (v < 0.34) viseme = 'mouth_e';
    else if (v < 0.62) viseme = Math.sin(time * 13.5) > 0.15 ? 'mouth_o' : 'mouth_e';
    else viseme = Math.cos(time * 9.0) > 0.45 ? 'mouth_o' : 'mouth_a';
  }

  for (const target of slots.mouth) {
    if (viseme) pose.attachment[target.index] = pickAttachment(target.slot, [viseme, 'mouth_a', 'face_talk', null]);
    else if (!/^mouth_(happy|smile)$/.test(pose.attachment[target.index] ?? '')) pose.attachment[target.index] = null;
  }
  for (const target of slots.backMouth) {
    const backViseme = viseme ? viseme.replace('mouth_', 'bm_') : null;
    pose.attachment[target.index] = backViseme
      ? pickAttachment(target.slot, [backViseme, 'bm_a', null])
      : null;
  }
}

export function applyNikkeLookAt(skeleton, pose, nx, ny, strength = 1) {
  // Subtle natural look-at: NEVER stretches shirt, neck, or legs!
  const cx = Math.max(-1, Math.min(1, nx)) * strength;
  const cy = Math.max(-1, Math.min(1, ny)) * strength;
  const roles = findBonesByRole(skeleton);

  for (const b of roles.torso) {
    pose.local[b].rotation += -cx * 1.4;
    pose.local[b].x += cx * 1.6;
    pose.local[b].y += cy * 1.2;
  }
  for (const b of roles.head) {
    pose.local[b].rotation += -cx * 4.2 + cy * 1.2;
    pose.local[b].x += cx * 2.4;
    pose.local[b].y += cy * 1.8;
  }
  for (const b of roles.armL) {
    pose.local[b].rotation += cy * 1.8 - cx * 1.0;
  }
  // On back-view, move primarily the SEPARATED floating arm+megaphone & head so the white shirt stays 100% crisp!
  for (const b of roles.bfTorso) {
    pose.local[b].rotation += -cx * 1.6 + cy * 0.9;
    pose.local[b].x += cx * 1.8;
    pose.local[b].y += cy * 1.2;
  }
  for (const b of roles.bfWeapon) {
    pose.local[b].rotation += cy * 6.5 - cx * 3.0;
    pose.local[b].x += cx * 3.0;
    pose.local[b].y += cy * 3.2;
  }
  for (const b of roles.bfHead) {
    pose.local[b].rotation += -cx * 3.4 + cy * 2.2;
  }
}

// Swap between the two views: white-out, change drawing while fully covered, fade back.
const SWAP_OUT = 0.14;
const SWAP_IN = 0.24;
const SWAP_TINT = Object.freeze([1, 0.9, 0.96]);
const BLEND_SECONDS = 0.3;
const EXPRESSIVE = new Set(['happy', 'wink']);

const ease = (t) => {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
};

export class NikkeController {
  constructor(skeleton) {
    this.skeleton = skeleton;
    this.pose = new Pose(skeleton);
    this.state = new AnimationState();
    this.slots = findSlotsByRole(skeleton);
    this.currentAnim = 'idle';
    this.stance = 'standing';
    this.returnTo = null;
    this.swap = null;
    this.inertia = null;
    this.inertiaPending = false;
    this.inertiaTime = 0;
    this.blinkTime = 0;
    // The last two un-offset poses, for the velocity inertialization starts from.
    this.history = [new PoseFrame(), new PoseFrame()];
    this.historyCount = 0;
    this.lastDt = 1 / 60;
    this.scratch = new PoseFrame();
    this.hasBlinkTrack = skeleton.animations.some((a) => a.name === '_blink_loop');

    this.state.setAnimation(skeleton, 0, 'idle', true, 0);
    if (this.hasBlinkTrack) this.state.setAnimation(skeleton, 2, '_blink_loop', true, 0);
  }

  stanceOf(animName) {
    return NIKKE_BACK_ANIMS.has(animName) && this.slots.back.length > 0 ? 'back' : 'standing';
  }

  /** Plays `animName`; one-shots go on to `returnTo` (reload to aim, others to idle). */
  play(animName, { returnTo = null } = {}) {
    if (!this.skeleton.animations.some((a) => a.name === animName)) return;
    const loop = NIKKE_LOOPING_ANIMS.has(animName);
    const next = { name: animName, loop, returnTo: loop ? null : (returnTo ?? (animName === 'reload' ? 'aim' : 'idle')) };
    const stance = this.stanceOf(animName);
    const covering = this.swap && !this.swap.switched;

    if (stance !== this.stance) {
      if (covering) this.swap.next = next;
      else this.swap = { time: 0, switched: false, next };
      this.returnTo = null;
      return;
    }
    // Asked to stay in this view before the swap happened: fade the white-out back from here.
    if (covering) this.swap = { time: SWAP_OUT + SWAP_IN * (1 - this.swap.time / SWAP_OUT), switched: true, next };
    if (loop && this.state.current?.name === animName) {
      this.returnTo = null;
      return;
    }
    this.start(next);
    this.inertiaPending = this.historyCount > 0;
  }

  start({ name, loop, returnTo }) {
    const previous = this.state.current?.name;
    this.state.setAnimation(this.skeleton, 0, name, loop, 0);
    this.returnTo = returnTo;
    this.currentAnim = name;
    if (EXPRESSIVE.has(name) || EXPRESSIVE.has(previous)) this.blinkTime = 0.09;
  }

  advance(dt) {
    if (this.swap) {
      this.swap.time += dt;
      if (!this.swap.switched && this.swap.time >= SWAP_OUT) {
        this.swap.switched = true;
        this.stance = this.stanceOf(this.swap.next.name);
        this.start(this.swap.next);
        this.inertia = null;
        this.inertiaPending = false;
        this.historyCount = 0;
      }
      if (this.swap.time >= SWAP_OUT + SWAP_IN) this.swap = null;
    }
    const entry = this.state.current;
    if (this.returnTo && entry && entry.time >= this.skeleton.animations[entry.animation].duration) {
      const target = this.returnTo;
      this.returnTo = null;
      this.play(target);
    }
  }

  /** How white the character is right now (0 = normal, 1 = fully covered). */
  get flash() {
    if (!this.swap) return 0;
    const t = this.swap.time;
    return t < SWAP_OUT ? ease(t / SWAP_OUT) : 1 - ease((t - SWAP_OUT) / SWAP_IN);
  }

  update(dt, { lookX = 0, lookY = 0, lookStrength = 0.85, lipSync = undefined, time = 0 } = {}) {
    this.advance(dt);
    if (this.hasBlinkTrack && this.state.tracks[2]) {
      const idles = ['idle', 'talk', 'aim'].includes(this.state.current?.name);
      this.state.tracks[2].alpha = idles ? 1 : 0;
    }
    this.state.update(this.skeleton, dt);
    if (this.swap) this.pose.resetPhysics();
    this.state.apply(this.skeleton, this.pose, (pose) => {
      this.applyInertia(pose, dt);
      if (this.blinkTime > 0) {
        this.blinkTime -= dt;
        for (const { index, slot } of [...this.slots.face, ...this.slots.backFace]) {
          pose.attachment[index] = pickAttachment(slot, ['face_blink', 'bk_blink', 'blink', null]);
        }
      }
      if (lipSync !== undefined) applyNikkeLipSync(this.skeleton, pose, lipSync, time);
      if (Math.abs(lookX) > 0.001 || Math.abs(lookY) > 0.001) applyNikkeLookAt(this.skeleton, pose, lookX, lookY, lookStrength);
      this.applyFlash(pose);
    });
    return this.pose;
  }

  applyInertia(pose, dt) {
    const [prev, prev2] = this.history;
    if (this.inertiaPending) {
      this.inertiaPending = false;
      this.scratch.copy(pose);
      this.inertia = new Inertia().begin(this.scratch, prev, this.historyCount > 1 ? prev2 : null, this.lastDt, BLEND_SECONDS);
      this.inertiaTime = 0;
    }
    if (this.inertia) {
      this.inertiaTime += dt;
      if (this.inertiaTime >= BLEND_SECONDS) this.inertia = null;
      else {
        this.scratch.copy(pose);
        this.inertia.apply(this.scratch, this.inertiaTime);
        this.scratch.restore(pose);
      }
    }
    this.history = [prev2.copy(pose), prev];
    this.historyCount++;
    this.lastDt = dt;
  }

  applyFlash(pose) {
    const f = this.flash;
    if (f <= 0) return;
    this.skeleton.slots.forEach((slot, i) => {
      const color = pose.color[i];
      if (slot.blend === 'additive') color[3] *= 1 - f;
      else {
        for (let k = 0; k < 3; k++) color[k] += (SWAP_TINT[k] - color[k]) * f;
        pose.dark[i] = SWAP_TINT.map((c) => c * f);
      }
    });
  }
}
