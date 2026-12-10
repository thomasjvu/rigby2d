# NIKKE-style preset

`applyNikkePreset(skeleton)` adds a full animation set and hair/cloth physics to a rig that
follows the naming below. `NikkeController` plays it. Source: `src/core/nikke_presets.js`.

## Rig contract

Two views live in one skeleton: a standing "lobby" drawing and a back-view "aim" drawing.

| What | Bones | Slots |
| --- | --- | --- |
| Standing body | `root`, `hips`, `spine`, `chest`, `neck`, `head`, `bangs`, `shoulder_l/r`, `arm_l/r`, `prop_*`, `bust_l/r`, `skirt_l/c/r` | `st_*`, `face_expr`, `mouth_viseme` |
| Back view | `bf_hips`, `bf_torso`, `bf_head`, `bf_weapon`, `bf_glute_l/r`, `bf_skirt_l/r` | `bk_*`, `bf_face_expr`, `bf_mouth_viseme` |
| Hair chains | `pt_<strand>_<n>`, `bf_pt_<strand>_<n>` | one mesh per view |
| Effects | | `burst_fx*`, `back_sonic_fx`, `reload_fx` (additive, hidden), `think_*` (thought dots, hidden, ordered from the head outwards) |

Attachments: `face_blink`, `face_happy`, `face_wink`; `bk_blink`; mouths `mouth_e/a/o/smile/happy`
and `bm_e/a/o`.

## Animations

`idle`, `talk`, `think`, `happy`, `wink`, `burst` (standing) and `aim`, `shoot`, `reload` (back view).
`_blink_loop` runs on track 2.

## Controller

```js
const ctrl = new NikkeController(skeleton);
ctrl.play('shoot');                 // one-shots return on their own: reload -> aim, others -> idle
const pose = ctrl.update(dt, { lookX, lookY, lipSync: 'mouth_a' });
renderer.drawSkeleton(skeleton, pose, textures);
```

- The two views are never crossfaded. A change of view whites the character out, swaps the
  drawing while covered and fades back (`ctrl.flash` is the current amount).
- Changes within a view inertialize over 0.3 s.
- Expression changes happen behind a short blink.
