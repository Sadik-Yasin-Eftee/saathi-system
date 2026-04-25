# Saathi (সাথী) — Driver Drowsiness Detection System

Backend + cross-platform mobile app for the Saathi driver drowsiness
detection project. Companion to the existing frontend at
[`drowsiness-detection-pro`][fe-repo].

This repo contains:

```
saathi-system/
├── backend/        FastAPI service: MediaPipe Face Mesh → PERCLOS-based
│                   fusion → graded alert policy → REST + WebSocket API.
├── mobile/         React Native + Expo app (iOS + Android, single
│                   codebase). Camera permissions module, on-device
│                   feature extraction, alert audio synthesis, bilingual
│                   (Bangla / English) UI.
├── docs/           Architecture + design rationale (HCI-aware alert
│                   sound design, PERCLOS choices, etc.).
├── docker-compose.yml
└── README.md       (this file)
```

[fe-repo]: https://github.com/Sadik-Yasin-Eftee/drowsiness-detection-pro

## Quick start

### Backend (Python 3.12)

```bash
cd backend
pip install -r requirements.txt
uvicorn app.api.main:app --reload
```

API is then at `http://localhost:8000`. OpenAPI docs at `/docs`.

Or with Docker:
```bash
docker compose up --build
```

### Backend tests

```bash
cd backend
pip install -r requirements-test.txt
pytest
```

68 unit + integration tests, all passing as of last commit.

### Mobile (Expo)

```bash
cd mobile
npm install
npm start              # Expo dev server
npm run android        # or
npm run ios
```

To point the app at a non-localhost backend, edit
`mobile/app.json` → `expo.extra.saathiBackendUrl` or override via
`EXPO_PUBLIC_SAATHI_BACKEND_URL` at build time.

### Mobile tests

```bash
cd mobile
npm install
npm test
```

## Architecture in one paragraph

The mobile app captures camera frames at ~5 Hz, extracts per-frame
features (Eye Aspect Ratio, Mouth Aspect Ratio, head pose) either
on-device or by uploading the frame, and POSTs them to
`/sessions/{id}/analyze`. The backend's `FusionEngine` maintains a
rolling 30 s window, computes PERCLOS, blink rate, yawn rate, head
instability, and a composite fatigue score. The `AlertPolicy` decides
when to fire a graded alert (Level 1 nudge → 2 warn → 3 urgent), with
sustain-time gating and cool-downs to suppress chatter. Each event ships
with an `AudioProfile` describing what tone, voice prompt, and haptic
the device should play — designed per HCI literature on driver alerting
(comfortable 500–1000 Hz tones, voice prompts in the user's language,
ascending klaxon for urgent, haptic-dominant night-quiet variant).

For the full design rationale see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## What's deliberately out of scope (per the project brief)

- **Map integration / rest-stop suggestions.** The brief explicitly
  said to skip this. The FE has placeholder screens; the BE has no
  endpoints for it.
- **Authentication.** Single-driver phone app, no accounts.
- **Persistent storage.** All session data is in-process memory and
  is dropped on session end (matches the FE's privacy posture:
  *"100% on-device processing, no images leave your phone"*).

## License

MIT (or whatever the parent project specifies).
