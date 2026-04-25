# Saathi — Architecture & Design Rationale

This document explains *why* the system is built the way it is. The
README covers *how* to run it; this covers the engineering reasoning
that went into it.

## 1. Layering

Both backend and mobile use the same layering principle: **each layer
depends only on the schemas from the layer below it, never on the
layer's runtime dependencies.** That's what makes everything testable
in isolation.

### Backend layers (bottom-up)

```
┌──────────────────────────────────────────────┐
│ api/main.py            FastAPI HTTP + WS      │ <- network surface
├──────────────────────────────────────────────┤
│ core/session_manager   Per-driver state       │ <- no I/O
├──────────────────────────────────────────────┤
│ alerts/policy          Sustain + cool-down    │ <- pure
│ alerts/audio_profiles  Tone/haptic catalog    │ <- pure
├──────────────────────────────────────────────┤
│ fusion/engine          PERCLOS, blink, yawn   │ <- pure (numpy only)
├──────────────────────────────────────────────┤
│ detection/processor    Orchestration          │
│ detection/features     EAR, MAR, head pose    │ <- pure (numpy only)
│ detection/landmark_*   MediaPipe wrapper      │ <- the only ML import
└──────────────────────────────────────────────┘
```

The pure-math layers (`features`, `fusion`, `policy`,
`audio_profiles`) account for ~70% of the line count and 100% of the
"is the science right" surface area. They're tested without MediaPipe
or OpenCV needing to be installed (`requirements-test.txt` is a
deliberately smaller pin set).

### Mobile layers (top-down)

```
App.tsx              3-state finite nav: splash → permissions → drive
├── screens/         Splash, Permissions, Drive
│    └── components/ AlertOverlay
├── hooks/           useDetectionLoop, usePermissionFlow
├── services/        SaathiClient (HTTP), featureExtractor
├── alerts/          AlertPlayer, toneSynth (pure)
├── permissions/     cameraPermissions (with injectable fake)
├── store/           zustand store (mirrors FE shape)
├── i18n/            Bilingual string table
└── types/           Shared shape with backend schemas
```

## 2. Detection pipeline

### Per-frame features

For each analyzed frame the pipeline computes:

- **EAR (Eye Aspect Ratio)** — Soukupová & Čech (2016) classic. 6
  landmark points per eye; ratio of vertical-to-horizontal distance.
  EAR <0.21 ⇒ closed; 0.21–0.25 ⇒ closing; >0.25 ⇒ open. Averaged
  across both eyes.
- **MAR (Mouth Aspect Ratio)** — same idea applied to the mouth.
  MAR >0.6 sustained ≥1.5 s = yawn.
- **Head pose** — `cv2.solvePnP` against a 6-point 3D face model,
  returning (pitch, yaw, roll). Y axis in the model points down to
  match image-coordinate convention (this was a real bug we fixed —
  without it, frontal faces returned ~180° roll).

The landmarks come from MediaPipe Face Mesh (468 points). MediaPipe
runs on CPU at 30 fps even on modest phones; we sample at 5 fps which
gives us 30 s of headroom in the PERCLOS window without backpressure.

### Temporal fusion

`FusionEngine` keeps four rolling windows:

| Window         | Length | Used for                  |
|----------------|--------|---------------------------|
| `_eye_window`  | 30 s   | PERCLOS                   |
| `_blink_events`| 60 s   | Blink rate                |
| `_yawn_events` | 120 s  | Yawn rate                 |
| `_head_window` | 10 s   | Head instability avg      |

PERCLOS = `(closed frames in window) / (total frames in window) × 100`.
Standard literature uses a 60 s window; we use 30 s because (a) a
60 s warm-up before *any* alert is too sluggish for a mobile UX,
(b) the fatigue score also rolls in time-on-task so we don't lose the
slow-build signal.

The composite **fatigue score** is a weighted sum:

```
fatigue = 40% × (PERCLOS/100)
        + 20% × |blink_rate - 17|/17    (deviation from baseline)
        + 20% × |head_instability|/30   (deg per second)
        + 20% × min(elapsed/2h, 1)      (time on task)
        + bonus for yawn rate           (capped)
```

Weights are intentionally identical to the FE's existing
`useDrowsinessSimulation` hook, so swapping the simulator for the real
backend is a contract-level swap, not a behavioral one.

## 3. Alert policy

`AlertPolicy.evaluate(state, now)` answers a different question from
the fusion layer: not *"how drowsy?"* but *"do we fire an alert?"*.

Three knobs:

1. **Sustain (`min_sustain_s = 1.5 s`)** — the same alert level must
   hold for at least 1.5 s before we fire. One-frame PERCLOS spikes
   don't trip the alarm. (This caught a real bug — the very first
   alert of every session was being suppressed by a `0.0` falsy
   initial value; we fixed it to use `is None`.)
2. **Cool-down (`cooldown_s = 20 s`)** — after firing, suppress
   *same-or-lower-level* alerts for 20 s. Keeps a sustained drowsy
   episode from spamming the driver.
3. **Upgrade override** — if the level *increases* during cool-down
   (NUDGE → URGENT), fire immediately. Severity escalation always
   punches through; only *re-firing* the same severity is rate-limited.

## 4. HCI-aware alert sound design

This is the AHCI-relevant part. The `audio_profiles.py` module
prescribes what the device should play for each alert level:

| Level | Tone                          | Voice                               | Haptic                      |
|-------|-------------------------------|-------------------------------------|------------------------------|
| 1 NUDGE  | Soft chime (660 → 880 Hz)  | "Stay alert" / "একটু সতর্ক হোন।"   | Light, 80 ms × 2             |
| 2 WARN   | Two-tone (523 / 784 Hz × 2)| "You seem tired…" / "আপনি ক্লান্ত…"| Medium, 120 ms × 2 + 200 ms  |
| 3 URGENT | Ascending klaxon (440→1046)| "Danger! Pull over." / "বিপদ! …"   | Heavy, 300 ms × 2 + 500 ms × 2 |

Design rationale (each backed by the driver-alerting literature):

- **500–1000 Hz fundamental band** — high enough to be clearly
  alerting, low enough to avoid the painful 2–4 kHz peak that feels
  like a fire alarm and induces startle. Patent literature on driver
  alerting consistently uses this range.
- **Voice prompts in the user's language** — speech mitigations
  reduce startle and increase compliance vs. pure tone alarms. We
  ship prompts in Bangla and English; the device's TTS renders them.
- **Voice *after* tone, never overlapping** — overlapping voice and
  tone reduces intelligibility of both.
- **Graded escalation, never skip-to-urgent** — sudden Level 3
  alerts on alert drivers cause counterproductive panic. The
  sustain-then-fire policy + the level-up-only-during-cooldown rule
  enforces graded escalation in the temporal axis.
- **Haptic on a separate channel** — vibration always fires, even
  in night-quiet mode. This is the cabin-friendly fallback for
  long-haul intercity buses (a common Bangladesh use-case where
  passengers are sleeping behind the driver).
- **Night-quiet variants drop the voice** — the assumption is the
  driver's hearing is fine but the cabin needs to stay quiet. The
  haptic strengthens to compensate.

## 5. Privacy

Per the FE's onboarding copy ("100% on-device processing, no images
leave your phone"), the system has two ingestion paths:

- **`/sessions/{id}/analyze`** — mobile already extracted features
  on-device; only abstract numbers go over the wire (EAR, MAR, head
  pose, eye state). **No image data.** This is the primary mobile path.
- **`/sessions/{id}/frame`** — uploads the JPEG. Used only for the
  dashboard demo and for thin clients without on-device CV. Frames
  are processed in-memory and not persisted.

Sessions live in process memory only. There is no database, no log
that contains personally-identifiable data, and `DELETE /sessions/{id}`
discards all per-session state by default.

## 6. Choice of mobile framework

**React Native + Expo** was picked over Flutter for two reasons:

1. **Codebase consistency** — the existing FE is React + TypeScript +
   Tailwind. Same language, similar component model, same team skills.
   Flutter would have been a context switch with no payoff.
2. **Permissions + camera maturity** — Expo's `expo-camera` and the
   `Linking.openSettings()` flow are first-class on both iOS and
   Android, with one shared codepath. We get the platform-specific
   "denied" vs "blocked" distinction (iOS) handled in
   `cameraPermissions.normalizeExpoStatus`.

The trade-off: for production-grade on-device face-mesh inference at
15+ fps with low jank, you want **`react-native-vision-camera` with
frame processors** instead of `expo-camera`'s `takePictureAsync`
polling. For the project submission the polling approach is fine and
keeps the app runnable in Expo Go without a custom dev client. The
`featureExtractor` interface is designed precisely so that swap is a
strategy switch (`LocalFeatureExtractor` ⇄ `ServerFeatureExtractor` ⇄
`ScriptedFeatureExtractor`), not a rewrite.

## 7. Test layering

| Layer          | Backend tests                       | Mobile tests              |
|----------------|-------------------------------------|---------------------------|
| Pure math      | `test_features.py` (15 tests)       | `toneSynth.test.ts`       |
| Stateful logic | `test_fusion.py` (13)               | `store.test.ts`           |
|                | `test_alert_policy.py` (15)         | `AlertPlayer.test.ts`     |
|                | `test_session_manager.py` (9)       | `permissions.test.ts`     |
| Integration    | `test_api.py` (16, FastAPI TestClient)| `saathiClient.test.ts`  |
| End-to-end     | `scripts/simulate_drive.py` (smoke) | (manual via Expo Go)      |

Running `pytest` in `backend/` brings up the entire suite without any
camera, GPU, or network. Running `npm test` in `mobile/` does the
same — every native module is mocked, every external service is
faked. **No test flake is acceptable.**

## 8. Known limitations / future work

- **No on-device face-mesh in the demo build.** The mobile app uses
  the `ScriptedFeatureExtractor` for the project submission — it
  produces a deterministic drive curve so the alert pipeline is
  visibly working without needing a real face. Production migration
  to MediaPipe Tasks for JS or a TFLite face-landmark model is the
  next step (interface already exists).
- **Single-instance backend.** Sessions are in-process memory.
  Multi-instance deployments need sticky-session routing on
  `session_id`. (Or swap `SessionManager` for a Redis-backed
  implementation — the interface is small.)
- **Map / rest-stop integration** — out of scope per the brief.
