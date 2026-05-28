const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { WebSocketServer, WebSocket } = require('ws');
require('dotenv').config();

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 4000;
const JWT_SECRET = process.env.JWT_SECRET || 'task-management-demo-secret';

app.use(cors());
app.use(express.json());

const users = new Map();
const tasksByUser = new Map();
const userConnections = new Map();
const wss = new WebSocketServer({ server });

function createToken(user) {
  return jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, {
    expiresIn: '1d',
  });
}

function authenticate(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Missing bearer token' });
  }

  const token = authHeader.split(' ')[1];

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Invalid token' });
  }
}

function broadcastToUser(userId, payload) {
  const connections = userConnections.get(userId);

  if (!connections) return;

  for (const connection of Array.from(connections)) {
    if (connection.readyState === WebSocket.OPEN) {
      connection.send(JSON.stringify(payload));
    } else {
      connections.delete(connection);
    }
  }

  if (connections.size === 0) {
    userConnections.delete(userId);
  }
}

wss.on('connection', (ws, request) => {
  const url = new URL(request.url, 'http://localhost');
  const token = url.searchParams.get('token');

  if (!token) {
    ws.close();
    return;
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const userId = payload.id;

    if (!userConnections.has(userId)) {
      userConnections.set(userId, new Set());
    }

    userConnections.get(userId).add(ws);

    ws.on('close', () => {
      const connections = userConnections.get(userId);

      if (connections) {
        connections.delete(ws);

        if (connections.size === 0) {
          userConnections.delete(userId);
        }
      }
    });
  } catch (error) {
    ws.close();
  }
});

app.post('/api/auth/register', (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Username and password are required' });
  }

  if (users.has(username)) {
    return res.status(409).json({ message: 'Username already exists' });
  }

  const user = {
    id: crypto.randomUUID(),
    username,
    password,
  };

  users.set(username, user);
  tasksByUser.set(user.id, []);

  const token = createToken(user);

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
    },
  });
});

app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;

  const user = users.get(username);

  if (!user || user.password !== password) {
    return res.status(401).json({ message: 'Invalid credentials' });
  }

  const token = createToken(user);

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
    },
  });
});

app.get('/api/tasks', authenticate, (req, res) => {
  const tasks = tasksByUser.get(req.user.id) || [];

  res.json({ tasks });
});

app.post('/api/tasks', authenticate, (req, res) => {
  const { title, description, priority, dueDate } = req.body;

  if (!title) {
    return res.status(400).json({ message: 'Title is required' });
  }

  const task = {
    id: crypto.randomUUID(),
    title,
    description: description || '',
    priority: priority || 'medium',
    dueDate: dueDate || '',
    status: 'todo',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    userId: req.user.id,
  };

  const userTasks = tasksByUser.get(req.user.id) || [];
  userTasks.unshift(task);
  tasksByUser.set(req.user.id, userTasks);

  broadcastToUser(req.user.id, {
    type: 'task-sync',
    action: 'created',
    task,
  });

  res.status(201).json({ task });
});

app.put('/api/tasks/:taskId', authenticate, (req, res) => {
  const { taskId } = req.params;
  const userTasks = tasksByUser.get(req.user.id) || [];
  const taskIndex = userTasks.findIndex((task) => task.id === taskId);

  if (taskIndex === -1) {
    return res.status(404).json({ message: 'Task not found' });
  }

  const updatedTask = {
    ...userTasks[taskIndex],
    ...req.body,
    updatedAt: new Date().toISOString(),
  };

  userTasks[taskIndex] = updatedTask;
  tasksByUser.set(req.user.id, userTasks);

  broadcastToUser(req.user.id, {
    type: 'task-sync',
    action: 'updated',
    task: updatedTask,
  });

  res.json({ task: updatedTask });
});

app.delete('/api/tasks/:taskId', authenticate, (req, res) => {
  const { taskId } = req.params;
  const userTasks = tasksByUser.get(req.user.id) || [];
  const remainingTasks = userTasks.filter((task) => task.id !== taskId);

  if (remainingTasks.length === userTasks.length) {
    return res.status(404).json({ message: 'Task not found' });
  }

  tasksByUser.set(req.user.id, remainingTasks);

  broadcastToUser(req.user.id, {
    type: 'task-sync',
    action: 'deleted',
    taskId,
  });

  res.status(204).send();
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Task manager API listening on port ${PORT}`);
});
