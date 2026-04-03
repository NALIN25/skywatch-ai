# 🚀 Deploy SkyWatch AI to GitHub + Railway (Free)

## Option A — Railway (Recommended, easiest free hosting)

### Step 1: Push to GitHub
```bash
cd skywatch4

# Initialize git
git init
git add .
git commit -m "SkyWatch AI v4"

# Create repo on github.com → New repository → "skywatch-ai" → Create
# Then:
git remote add origin https://github.com/YOUR_USERNAME/skywatch-ai.git
git branch -M main
git push -u origin main
```

### Step 2: Create .gitignore (IMPORTANT — keeps your secrets safe)
Create a file called `.gitignore` with this content:
```
node_modules/
data/
.env
*.db
*.db-shm
*.db-wal
.DS_Store
```

### Step 3: Deploy on Railway
1. Go to https://railway.app → Sign in with GitHub
2. Click **New Project** → **Deploy from GitHub repo**
3. Select your `skywatch-ai` repository
4. Railway auto-detects Node.js and deploys

### Step 4: Add environment variables on Railway
In Railway dashboard → your project → **Variables** → Add all from your `.env`:
```
SERPAPI_KEY=your_key
GROQ_API_KEY=your_key
GMAIL_USER=your@gmail.com
GMAIL_APP_PASSWORD=your16charpassword
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id
DUFFEL_ACCESS_TOKEN=your_token
PRICE_CHECK_INTERVAL_MINUTES=120
ALERT_COOLDOWN_HOURS=6
DB_PATH=./data/flights.db
PORT=3000
```

### Step 5: Get your live URL
Railway → your project → **Settings** → **Domains** → Generate domain
Your app will be live at: `https://skywatch-ai-production.up.railway.app`

---

## Option B — Render.com (Also free)

1. Push to GitHub (same as Step 1-2 above)
2. Go to https://render.com → New → Web Service
3. Connect GitHub repo → Select `skywatch-ai`
4. Settings:
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Environment: Node
5. Add all environment variables in the Environment tab
6. Click **Create Web Service**

---

## Option C — Run locally on your machine always-on

If you want to just keep it running on your laptop/PC:

### On Mac/Linux:
```bash
# Install pm2 (process manager — keeps app running after terminal closes)
npm install -g pm2

cd skywatch4
npm install
pm2 start server.js --name skywatch
pm2 save
pm2 startup  # follow the instructions shown
```

### On Windows:
```bash
npm install -g pm2
cd skywatch4
npm install
pm2 start server.js --name skywatch
pm2 save
```

Now your app runs at `http://localhost:3000` even after you close the terminal.

---

## Important: .gitignore to protect your API keys

Your `.env` file contains API keys — NEVER commit this to GitHub.
The `.gitignore` file above prevents it from being uploaded.

If you accidentally push `.env`, immediately:
1. Rotate all your API keys (generate new ones)
2. Remove `.env` from git history

---

## After deployment — update your .env on server

The app reads from environment variables. On Railway/Render, set them in their dashboard.
On your local machine, edit `.env` directly.

To update a deployed app after code changes:
```bash
git add .
git commit -m "update"
git push
# Railway/Render auto-redeploys on push
```
