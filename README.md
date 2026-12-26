# FlowPilot Backend

Express API + MongoDB + Agenda background worker for FlowPilot.

## Requirements
- Node.js 18+
- MongoDB (local or Atlas M0)

## Setup & Run

1. Install dependencies:
   ```bash
   npm install
   ```

2. Create `.env` from `.env.example`:
   ```bash
   cp .env.example .env
   ```
   Fill in the required variables:
   ```env
   MONGODB_URI=<your-mongodb-uri>
   JWT_SECRET=<random-secret-min-16-chars>
   APP_URL=http://localhost:3000
   API_URL=http://localhost:4000
   RUN_WORKER=true
   BILLING_PROVIDER=mock
   AI_PROVIDER=mock
   ```
   *(For real AI suggestions, set `AI_PROVIDER=groq`, `AI_API_KEY`, and `AI_MODEL=openai/gpt-oss-20b`.)*

3. (Optional) Seed demo accounts:
   ```bash
   npm run seed
   ```
   - User (`pro`): `user@flowpilot.local` / `DemoUser123!`
   - Admin (`business`): `admin@flowpilot.local` / `DemoAdmin123!`

4. Start the server (API + embedded worker):
   ```bash
   npm run dev
   ```
   API runs on `http://localhost:4000` (health check: `GET /api/health`).

## Other Commands
- `npm start` — run in production mode
- `npm run worker` — run worker separately (when `RUN_WORKER=false`)
- `npm run lint` — run ESLint
- `npm test` — run tests

> **Windows PowerShell:** Use `npm.cmd` if `npm` scripts are blocked.
