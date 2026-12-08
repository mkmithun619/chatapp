import { verifyToken } from '@clerk/backend'
import cors from 'cors'
import dotenv from 'dotenv'
import express from 'express'
import { createServer } from 'node:http'
import mongoose from 'mongoose'
import { dirname, resolve } from 'node:path'
import { Server } from 'socket.io'
import { fileURLToPath } from 'node:url'
import Conversation from './models/Conversation.js'
import Message from './models/Message.js'
import User from './models/User.js'

const backendDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: resolve(backendDirectory, '.env') })

const PORT = process.env.PORT || 5000
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173'
const app = express()
const httpServer = createServer(app)
const io = new Server(httpServer, {
  cors: {
    origin: CLIENT_URL,
  },
})

app.use(cors({ origin: CLIENT_URL }))
app.use(express.json({ limit: '10kb' }))

function getTokenFromHeader(header = '') {
  const [scheme, token] = header.split(' ')
  return scheme === 'Bearer' && token ? token : null
}

async function getClerkUserId(token) {
  const claims = await verifyToken(token, {
    secretKey: process.env.CLERK_SECRET_KEY,
    authorizedParties: [CLIENT_URL],
  })

  if (typeof claims.sub !== 'string' || !claims.sub) {
    throw new Error('The Clerk session token has no user ID.')
  }

  return claims.sub
}

async function requireAuth(request, response, next) {
  const token = getTokenFromHeader(request.headers.authorization)
  if (!token) {
    response.status(401).json({ error: 'Sign in to continue.' })
    return
  }

  try {
    request.clerkUserId = await getClerkUserId(token)
    next()
  } catch {
    response.status(401).json({ error: 'Your session is invalid or expired. Please sign in again.' })
  }
}

function asyncHandler(handler) {
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next)
  }
}

function serializeUser(user) {
  return {
    _id: user._id.toString(),
    displayName: user.displayName,
    imageUrl: user.imageUrl || '',
  }
}

function serializeMessage(message) {
  return {
    _id: message._id.toString(),
    conversationId: message.conversationId.toString(),
    sender: serializeUser(message.sender),
    text: message.text,
    createdAt: message.createdAt,
  }
}

function serializeConversation(conversation) {
  return {
    _id: conversation._id.toString(),
    participants: conversation.participants.map(serializeUser),
    lastMessage: conversation.lastMessage
      ? serializeMessage(conversation.lastMessage)
      : null,
    updatedAt: conversation.updatedAt,
  }
}

async function findConversationForDisplay(conversationId) {
  return Conversation.findById(conversationId)
    .populate('participants', 'displayName imageUrl')
    .populate({
      path: 'lastMessage',
      populate: { path: 'sender', select: 'displayName imageUrl' },
    })
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok' })
})

app.post('/api/users/me', requireAuth, asyncHandler(async (request, response) => {
  const displayName = typeof request.body.displayName === 'string'
    ? request.body.displayName.trim()
    : ''
  const imageUrl = typeof request.body.imageUrl === 'string'
    ? request.body.imageUrl
    : ''

  if (!displayName || displayName.length > 60) {
    response.status(400).json({ error: 'Your display name must be between 1 and 60 characters.' })
    return
  }

  const user = await User.findOneAndUpdate(
    { clerkId: request.clerkUserId },
    { $set: { displayName, imageUrl } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  )

  response.json({ user: serializeUser(user) })
}))

app.get('/api/users', requireAuth, asyncHandler(async (request, response) => {
  const currentUser = await User.findOne({ clerkId: request.clerkUserId }).select('_id')
  if (!currentUser) {
    response.status(404).json({ error: 'Your profile is still being set up. Please try again.' })
    return
  }

  const search = typeof request.query.search === 'string'
    ? request.query.search.trim().slice(0, 40)
    : ''
  const searchFilter = search
    ? { displayName: { $regex: escapeRegExp(search), $options: 'i' } }
    : {}
  const users = await User.find({
    _id: { $ne: currentUser._id },
    ...searchFilter,
  })
    .select('displayName imageUrl')
    .sort({ displayName: 1 })
    .limit(100)
    .lean()

  response.json({ users: users.map(serializeUser) })
}))

app.get('/api/conversations', requireAuth, asyncHandler(async (request, response) => {
  const currentUser = await User.findOne({ clerkId: request.clerkUserId }).select('_id')
  if (!currentUser) {
    response.status(404).json({ error: 'Your profile is still being set up. Please try again.' })
    return
  }

  const conversations = await Conversation.find({ participants: currentUser._id })
    .sort({ updatedAt: -1 })
    .populate('participants', 'displayName imageUrl')
    .populate({
      path: 'lastMessage',
      populate: { path: 'sender', select: 'displayName imageUrl' },
    })
    .lean()

  response.json({ conversations: conversations.map(serializeConversation) })
}))

app.post('/api/conversations', requireAuth, asyncHandler(async (request, response) => {
  const recipientId = request.body.recipientId
  if (!mongoose.isValidObjectId(recipientId)) {
    response.status(400).json({ error: 'Choose a valid person to start a conversation.' })
    return
  }

  const currentUser = await User.findOne({ clerkId: request.clerkUserId })
  if (!currentUser) {
    response.status(404).json({ error: 'Your profile is still being set up. Please try again.' })
    return
  }

  if (currentUser._id.equals(recipientId)) {
    response.status(400).json({ error: 'You cannot start a conversation with yourself.' })
    return
  }

  const recipient = await User.findById(recipientId)
  if (!recipient) {
    response.status(404).json({ error: 'That user could not be found.' })
    return
  }

  const participants = [currentUser._id, recipient._id]
  const pairKey = participants.map((participant) => participant.toString()).sort().join(':')
  let conversation

  try {
    conversation = await Conversation.findOneAndUpdate(
      { pairKey },
      { $setOnInsert: { pairKey, participants } },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    )
  } catch (error) {
    if (error.code !== 11000) throw error
    conversation = await Conversation.findOne({ pairKey })
  }

  const completeConversation = await findConversationForDisplay(conversation._id)
  response.json({ conversation: serializeConversation(completeConversation) })
}))

app.get('/api/conversations/:conversationId/messages', requireAuth, asyncHandler(async (request, response) => {
  const { conversationId } = request.params
  if (!mongoose.isValidObjectId(conversationId)) {
    response.status(400).json({ error: 'That conversation does not exist.' })
    return
  }

  const user = await User.findOne({ clerkId: request.clerkUserId }).select('_id')
  const conversation = user
    ? await Conversation.findOne({ _id: conversationId, participants: user._id }).select('_id')
    : null

  if (!conversation) {
    response.status(404).json({ error: 'That conversation does not exist.' })
    return
  }

  const messages = await Message.find({ conversationId })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate('sender', 'displayName imageUrl')
    .lean()

  response.json({ messages: messages.reverse().map(serializeMessage) })
}))

io.use(async (socket, next) => {
  const token = typeof socket.handshake.auth?.token === 'string'
    ? socket.handshake.auth.token
    : ''

  if (!token) {
    next(new Error('Sign in before connecting to chat.'))
    return
  }

  try {
    socket.data.clerkUserId = await getClerkUserId(token)
    next()
  } catch {
    next(new Error('Your chat session is invalid or expired.'))
  }
})

io.on('connection', (socket) => {
  socket.on('conversation:join', async (payload, acknowledge) => {
    const conversationId = payload?.conversationId
    if (!mongoose.isValidObjectId(conversationId)) {
      acknowledge?.({ error: 'Choose a valid conversation.' })
      return
    }

    try {
      const user = await User.findOne({ clerkId: socket.data.clerkUserId }).select('_id')
      const conversation = user
        ? await Conversation.findOne({
          _id: conversationId,
          participants: user._id,
        }).select('_id')
        : null

      if (!conversation) {
        acknowledge?.({ error: 'You do not have access to that conversation.' })
        return
      }

      const room = conversation._id.toString()
      if (socket.data.conversationRoom) {
        await socket.leave(socket.data.conversationRoom)
      }
      await socket.join(room)
      socket.data.conversationRoom = room

      const messages = await Message.find({ conversationId: conversation._id })
        .sort({ createdAt: -1 })
        .limit(50)
        .populate('sender', 'displayName imageUrl')
        .lean()

      acknowledge?.({ messages: messages.reverse().map(serializeMessage) })
    } catch (error) {
      console.error('Could not load conversation messages:', error)
      acknowledge?.({ error: 'Could not load messages. Please try again.' })
    }
  })

  socket.on('message:send', async (payload, acknowledge) => {
    const { conversationId } = payload || {}
    const text = typeof payload?.text === 'string' ? payload.text.trim() : ''

    if (!mongoose.isValidObjectId(conversationId)) {
      acknowledge?.({ error: 'Choose a valid conversation.' })
      return
    }

    if (!text || text.length > 2000) {
      acknowledge?.({ error: 'Messages must be between 1 and 2,000 characters.' })
      return
    }

    try {
      const user = await User.findOne({ clerkId: socket.data.clerkUserId }).select('_id')
      const conversation = user
        ? await Conversation.findOne({
          _id: conversationId,
          participants: user._id,
        })
        : null

      if (!conversation) {
        acknowledge?.({ error: 'You do not have access to that conversation.' })
        return
      }

      const message = await Message.create({
        conversationId: conversation._id,
        sender: user._id,
        text,
      })
      await message.populate('sender', 'displayName imageUrl')
      conversation.lastMessage = message._id
      conversation.updatedAt = message.createdAt
      await conversation.save()

      io.to(conversation._id.toString()).emit('message:new', serializeMessage(message))
      acknowledge?.({ ok: true })
    } catch (error) {
      console.error('Could not save direct message:', error)
      acknowledge?.({ error: 'Your message could not be saved. Please try again.' })
    }
  })
})

app.use((error, _request, response, _next) => {
  console.error('API request failed:', error)
  response.status(500).json({ error: 'Something went wrong. Please try again.' })
})

async function startServer() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI is missing. Add it to backend/.env before starting the server.')
  }
  if (!process.env.CLERK_SECRET_KEY) {
    throw new Error('CLERK_SECRET_KEY is missing. Add it to backend/.env before starting the server.')
  }

  await mongoose.connect(process.env.MONGODB_URI)
  httpServer.listen(PORT, () => {
    console.log(`Chat server is running at http://localhost:${PORT}`)
  })
}

startServer().catch((error) => {
  console.error('Could not start the chat server:', error.message)
  process.exitCode = 1
})
