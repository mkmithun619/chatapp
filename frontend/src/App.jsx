import {
  ClerkProvider,
  Show,
  SignInButton,
  SignUpButton,
  UserButton,
  useAuth,
  useUser,
} from '@clerk/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import './App.css'

const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:5000'

function getInitials(name = '') {
  return name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase() || '?'
}

function formatTime(date) {
  return new Date(date).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })
}

async function authenticatedRequest(path, getToken, options = {}) {
  const token = await getToken()
  if (!token) throw new Error('Your session expired. Please sign in again.')

  const response = await fetch(`${SERVER_URL}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
      Authorization: `Bearer ${token}`,
    },
  })
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) {
    const message = response.status === 404
      ? 'The backend does not have this API route. Check VITE_SERVER_URL and restart the updated backend from the backend folder.'
      : `The backend returned a non-JSON response (HTTP ${response.status}). Check that the updated backend is running.`
    throw new Error(message)
  }

  let result
  try {
    result = await response.json()
  } catch {
    throw new Error('The backend returned invalid JSON. Check the backend logs and try again.')
  }

  if (!response.ok) {
    throw new Error(result.error || 'The request could not be completed.')
  }

  return result
}

function mergeMessages(existing, incoming) {
  const uniqueMessages = new Map()
  for (const message of [...existing, ...incoming]) {
    uniqueMessages.set(message._id, message)
  }
  return [...uniqueMessages.values()].sort(
    (first, second) => new Date(first.createdAt) - new Date(second.createdAt),
  )
}

function AuthLanding() {
  return (
    <main className="join-page">
      <section className="join-card">
        <div className="brand-mark">b</div>
        <p className="eyebrow">A little space to talk</p>
        <h1>Welcome to Bloom</h1>
        <p className="join-description">
          Sign in to catch up with friends or start a private conversation.
        </p>
        <div className="auth-actions">
          <SignInButton mode="modal">
            <button className="primary-button join-button" type="button">
              Sign in <span aria-hidden="true">→</span>
            </button>
          </SignInButton>
          <SignUpButton mode="modal">
            <button className="secondary-button" type="button">Create an account</button>
          </SignUpButton>
        </div>
        <p className="join-note">Your conversations are only visible to you and the person you message.</p>
      </section>
    </main>
  )
}

function getOtherParticipant(conversation, currentUserId) {
  return conversation.participants.find((participant) => participant._id !== currentUserId)
}

function DirectMessages() {
  const { getToken, isLoaded, isSignedIn, userId } = useAuth()
  const { user } = useUser()
  const [currentUser, setCurrentUser] = useState(null)
  const [users, setUsers] = useState([])
  const [conversations, setConversations] = useState([])
  const [selectedConversationId, setSelectedConversationId] = useState('')
  const [messageState, setMessageState] = useState({ conversationId: '', messages: [] })
  const [connectionState, setConnectionState] = useState({
    conversationId: '',
    status: 'disconnected',
  })
  const [search, setSearch] = useState('')
  const [messageInput, setMessageInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const socketRef = useRef(null)
  const messageListRef = useRef(null)

  const displayName = user?.fullName?.trim()
    || user?.username
    || user?.primaryEmailAddress?.emailAddress?.split('@')[0]
    || 'New user'
  const imageUrl = user?.imageUrl || ''

  const request = useCallback(
    (path, options) => authenticatedRequest(path, getToken, options),
    [getToken],
  )
  const messages = useMemo(
    () => messageState.conversationId === selectedConversationId
      ? messageState.messages
      : [],
    [messageState, selectedConversationId],
  )
  const status = !selectedConversationId
    ? 'disconnected'
    : connectionState.conversationId === selectedConversationId
      ? connectionState.status
      : 'connecting'

  useEffect(() => {
    let cancelled = false

    async function loadChatData() {
      if (!isLoaded || !isSignedIn || !userId) return
      setLoading(true)
      setError('')

      try {
        const profileResult = await request('/api/users/me', {
          method: 'POST',
          body: JSON.stringify({ displayName, imageUrl }),
        })
        const [userResult, conversationResult] = await Promise.all([
          request('/api/users'),
          request('/api/conversations'),
        ])

        if (cancelled) return
        setCurrentUser(profileResult.user)
        setUsers(userResult.users)
        setConversations(conversationResult.conversations)
        setSelectedConversationId((current) => (
          current || conversationResult.conversations[0]?._id || ''
        ))
      } catch (requestError) {
        if (!cancelled) setError(requestError.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadChatData()
    return () => {
      cancelled = true
    }
  }, [displayName, imageUrl, isLoaded, isSignedIn, request, userId])

  useEffect(() => {
    const conversationId = selectedConversationId
    if (!isLoaded || !isSignedIn || !conversationId) {
      return undefined
    }

    let cancelled = false
    let socket

    async function connectToConversation() {
      try {
        const token = await getToken()
        if (!token || cancelled) return

        socket = io(SERVER_URL, { auth: { token }, autoConnect: false })
        socketRef.current = socket

        socket.on('connect', () => {
          socket.emit('conversation:join', { conversationId }, (result) => {
            if (result?.error) {
              setError(result.error)
              setConnectionState({ conversationId, status: 'error' })
              return
            }
            setMessageState((current) => ({
              conversationId,
              messages: mergeMessages(
                current.conversationId === conversationId ? current.messages : [],
                result.messages,
              ),
            }))
            setError('')
            setConnectionState({ conversationId, status: 'connected' })
          })
        })

        socket.on('message:new', (message) => {
          if (message.conversationId !== conversationId) return
          setMessageState((current) => ({
            conversationId,
            messages: mergeMessages(
              current.conversationId === conversationId ? current.messages : [],
              [message],
            ),
          }))
          setConversations((current) => current.map((conversation) => (
            conversation._id === conversationId
              ? { ...conversation, lastMessage: message, updatedAt: message.createdAt }
              : conversation
          )).sort((first, second) => (
            new Date(second.updatedAt) - new Date(first.updatedAt)
          )))
        })

        socket.on('connect_error', () => {
          setError('Could not connect to chat. Check that the backend is running.')
          setConnectionState({ conversationId, status: 'error' })
        })

        socket.on('disconnect', () => {
          setConnectionState({ conversationId, status: 'disconnected' })
        })

        socket.connect()
      } catch {
        if (!cancelled) {
          setError('Could not get your sign-in session. Please sign in again.')
          setConnectionState({ conversationId, status: 'error' })
        }
      }
    }

    connectToConversation()

    return () => {
      cancelled = true
      socket?.disconnect()
      if (socketRef.current === socket) socketRef.current = null
    }
  }, [getToken, isLoaded, isSignedIn, selectedConversationId])

  useEffect(() => {
    const list = messageListRef.current
    if (list) list.scrollTop = list.scrollHeight
  }, [messages])

  const selectedConversation = conversations.find(
    (conversation) => conversation._id === selectedConversationId,
  )
  const selectedPerson = selectedConversation && currentUser
    ? getOtherParticipant(selectedConversation, currentUser._id)
    : null
  const filteredUsers = useMemo(() => {
    const query = search.trim().toLowerCase()
    return users
      .filter((person) => person.displayName.toLowerCase().includes(query))
      .slice(0, 30)
  }, [search, users])

  async function startConversation(person) {
    setError('')
    try {
      const result = await request('/api/conversations', {
        method: 'POST',
        body: JSON.stringify({ recipientId: person._id }),
      })
      setConversations((current) => [
        result.conversation,
        ...current.filter((item) => item._id !== result.conversation._id),
      ])
      setSelectedConversationId(result.conversation._id)
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  function sendMessage(event) {
    event.preventDefault()
    const text = messageInput.trim()
    if (!text || !selectedConversationId || status !== 'connected' || !socketRef.current) return

    socketRef.current.emit(
      'message:send',
      { conversationId: selectedConversationId, text },
      (result) => {
        if (result?.error) {
          setError(result.error)
          return
        }
        setMessageInput('')
      },
    )
  }

  return (
    <main className="chat-shell">
      <aside className="sidebar">
        <a className="brand" href="/" onClick={(event) => event.preventDefault()}>
          <span className="brand-mark">b</span>
          <span>Bloom</span>
        </a>

        <div className="sidebar-label">CONVERSATIONS</div>
        <div className="conversation-list">
          {conversations.map((conversation) => {
            const person = currentUser
              ? getOtherParticipant(conversation, currentUser._id)
              : null
            if (!person) return null

            return (
              <button
                className={`conversation-link ${selectedConversationId === conversation._id ? 'active' : ''}`}
                key={conversation._id}
                onClick={() => setSelectedConversationId(conversation._id)}
                type="button"
              >
                <span className="avatar avatar-small">{getInitials(person.displayName)}</span>
                <span className="conversation-copy">
                  <strong>{person.displayName}</strong>
                  <span>{conversation.lastMessage?.text || 'Start a conversation'}</span>
                </span>
              </button>
            )
          })}
          {!loading && conversations.length === 0 && (
            <p className="sidebar-empty">Your private chats will show up here.</p>
          )}
        </div>

        <div className="sidebar-label people-label">FIND PEOPLE</div>
        <input
          aria-label="Search people"
          className="people-search"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by name"
          value={search}
        />
        <div className="people-list">
          {filteredUsers.map((person) => (
            <button
              className="person-link"
              key={person._id}
              onClick={() => startConversation(person)}
              type="button"
            >
              <span className="avatar avatar-small">{getInitials(person.displayName)}</span>
              <span>{person.displayName}</span>
              <span className="start-chat-icon">+</span>
            </button>
          ))}
          {!loading && filteredUsers.length === 0 && (
            <p className="sidebar-empty">
              {users.length ? 'No people match your search.' : 'No other people have joined yet.'}
            </p>
          )}
        </div>

        <div className="sidebar-bottom">
          <div className="profile-card">
            <div className="avatar avatar-small">
              {currentUser?.imageUrl
                ? <img alt="" src={currentUser.imageUrl} />
                : getInitials(currentUser?.displayName)}
            </div>
            <div className="profile-copy">
              <strong>{currentUser?.displayName || displayName}</strong>
              <span>Signed in</span>
            </div>
            <UserButton />
          </div>
        </div>
      </aside>

      <section className="chat-panel">
        <header className="chat-header">
          <div className="room-heading">
            {selectedPerson ? (
              <div className="avatar">{getInitials(selectedPerson.displayName)}</div>
            ) : (
              <div className="room-heading-icon">✉</div>
            )}
            <div>
              <h1>{selectedPerson?.displayName || 'Your messages'}</h1>
              <p>{selectedPerson ? 'Private conversation' : 'One-to-one chats, just between you two'}</p>
            </div>
          </div>
          {selectedConversation && (
            <div className="header-status">
              <span className={`status-dot ${status}`} />
              <span>
                {status === 'connected'
                  ? 'Connected'
                  : status === 'error'
                    ? 'Connection issue'
                    : status === 'disconnected'
                      ? 'Offline'
                      : 'Connecting…'}
              </span>
            </div>
          )}
        </header>

        {error && <div className="error-banner" role="alert">{error}</div>}

        {loading ? (
          <div className="empty-state"><p>Getting your conversations ready…</p></div>
        ) : selectedConversation ? (
          <>
            <div className="message-list" ref={messageListRef} aria-live="polite">
              {messages.length === 0 ? (
                <div className="welcome-card">
                  <div className="welcome-icon">✳</div>
                  <h2>Say hello to {selectedPerson?.displayName}.</h2>
                  <p>This conversation is private between the two of you.</p>
                </div>
              ) : messages.map((message) => {
                const isOwnMessage = message.sender._id === currentUser?._id
                return (
                  <article
                    className={`message ${isOwnMessage ? 'message-own' : ''}`}
                    key={message._id}
                  >
                    <div className={`avatar ${isOwnMessage ? 'avatar-own' : ''}`}>
                      {message.sender.imageUrl
                        ? <img alt="" src={message.sender.imageUrl} />
                        : getInitials(message.sender.displayName)}
                    </div>
                    <div className="message-content">
                      <div className="message-meta">
                        <strong>{message.sender.displayName}</strong>
                        <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>
                      </div>
                      <p>{message.text}</p>
                    </div>
                  </article>
                )
              })}
            </div>

            <form className="composer" onSubmit={sendMessage}>
              <input
                aria-label="Write a private message"
                autoComplete="off"
                maxLength={2000}
                placeholder={status === 'connected' ? `Message ${selectedPerson?.displayName}…` : 'Waiting for connection…'}
                value={messageInput}
                onChange={(event) => setMessageInput(event.target.value)}
              />
              <span className="composer-hint">Enter to send</span>
              <button
                aria-label="Send message"
                className="send-button"
                disabled={!messageInput.trim() || status !== 'connected'}
                type="submit"
              >
                ↑
              </button>
            </form>
          </>
        ) : (
          <div className="empty-state">
            <div className="welcome-icon">✳</div>
            <h2>{loading ? 'Loading your chats…' : 'A good conversation starts here.'}</h2>
            <p>Choose someone from Find People to start a private chat.</p>
          </div>
        )}
        <footer className="chat-footer">Your conversations are private, one person at a time.</footer>
      </section>
    </main>
  )
}

function App() {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY

  if (!publishableKey) {
    return (
      <main className="join-page">
        <section className="join-card">
          <h1>Clerk setup needed</h1>
          <p className="join-description">
            Add <code>VITE_CLERK_PUBLISHABLE_KEY</code> to <code>frontend/.env.local</code>, then restart Vite.
          </p>
        </section>
      </main>
    )
  }

  return (
    <ClerkProviderWrapper publishableKey={publishableKey}>
      <Show when="signed-out"><AuthLanding /></Show>
      <Show when="signed-in"><DirectMessages /></Show>
    </ClerkProviderWrapper>
  )
}

function ClerkProviderWrapper({ publishableKey, children }) {
  return <ClerkProvider publishableKey={publishableKey}>{children}</ClerkProvider>
}

export default App
