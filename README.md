# Bloom Chat

A beginner-friendly one-to-one chat app built with MongoDB, Express, React, Node.js, Socket.IO, and Clerk.

## What it does

- Uses Clerk for sign-up, sign-in, and user sessions.
- Lets signed-in users find other users and open private conversations.
- Verifies the Clerk session token on the REST API and Socket.IO connection.
- Saves direct messages in MongoDB and loads the latest 50 when opening a conversation.
- Only the two conversation participants can read or send messages.

## Requirements

- Node.js 20.19 or newer (or 22.12 or newer)
- MongoDB running locally, or a MongoDB Atlas connection string
- A Clerk application with its publishable and secret keys

## Configure environment variables

Use the example files as a reference. If the local files do not exist yet, copy them:

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env.local
```

If either local file already exists, do not overwrite it; add only any missing settings shown in the example. In particular, keep your existing `MONGODB_URI`.

In the Clerk Dashboard, create or select your Clerk application and set these values if they are not already configured:

- `VITE_CLERK_PUBLISHABLE_KEY` in `frontend/.env.local`
- `CLERK_SECRET_KEY` in `backend/.env`

Keep the secret key only in the backend environment file. Do not commit either `.env` file.

In `backend/.env`, set `MONGODB_URI` to your MongoDB connection string. For a local MongoDB server, the example value is:

```text
MONGODB_URI=mongodb://127.0.0.1:27017/bloom-chat
```

The default `CLIENT_URL` and `VITE_SERVER_URL` values are for local development. Keep `CLIENT_URL` equal to the frontend origin, because the backend checks it when validating Clerk sessions.

## Start the backend

In a terminal:

```powershell
cd backend
npm install
npm run dev
```

The backend runs at `http://localhost:5000`. Check `http://localhost:5000/api/health` to see whether it is running.

## Start the frontend

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open the local address printed by Vite (usually `http://localhost:5173`). Create two user accounts in separate browsers to try a private conversation.

## How direct messages work

1. Clerk signs in the user and gives the frontend a session token.
2. The frontend sends that token with API requests and when it connects to Socket.IO.
3. The backend verifies the token and uses its Clerk user ID to identify the sender.
4. The backend stores messages with a conversation ID and sender ID.
5. Before loading or sending messages, the backend checks that the signed-in user is one of the conversation's two participants.

The main files to explore are `frontend/src/App.jsx`, `backend/src/server.js`, and the models in `backend/src/models/`.
