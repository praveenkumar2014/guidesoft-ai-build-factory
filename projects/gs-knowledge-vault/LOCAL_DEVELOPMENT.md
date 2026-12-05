# Local Development & Connectivity — gs-knowledge-vault

## Local URLs & Ports
- **Default App Port**: `5173` (`http://localhost:5173`)
- **Databases**: None detected

## Step-by-Step Local Setup
1. Copy `.env.example` to `.env` (or `.env.local`) if environment variables are required.
2. Start local database / Docker services if applicable (`docker compose up -d`).
3. Install packages: `npm ci || npm install`
4. Start the application: `npm run dev`

## Build & Test Commands
- Build: `npm run build`
- Test: `npm run test`
- Lint: `Not defined in package.json`
