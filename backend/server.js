const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const path = require('path');

const app = express();
const server = http.createServer(app);

// Configure CORS for production
const io = socketIo(server, {
  cors: {
    origin: process.env.FRONTEND_URL || "http://localhost:3000",
    methods: ["GET", "POST"],
    credentials: true
  }
});

app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:3000",
  credentials: true
}));
app.use(express.json());

// Serve admin interface
app.use(express.static(path.join(__dirname, 'public')));

// Store active connections
const activeConnections = new Map();
const liveAgents = new Map();
const pendingConnections = new Map();

// Routes
app.get('/', (req, res) => {
  res.json({ 
    message: 'Judith De Salit - Live Agent Chat Server',
    status: 'running',
    timestamp: new Date().toISOString()
  });
});

app.get('/health', (req, res) => {
  res.json({ 
    status: 'healthy',
    activeConnections: activeConnections.size,
    pendingConnections: pendingConnections.size,
    liveAgents: liveAgents.size
  });
});

// Get pending connections for admin
app.get('/admin/pending', (req, res) => {
  res.json(Array.from(pendingConnections.values()));
});

// Get all active connections for admin
app.get('/admin/connections', (req, res) => {
  res.json(Array.from(activeConnections.values()));
});

// Socket.io connection handling
io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  // Customer joins
  socket.on('customer-join', (customerData) => {
    const connection = {
      socketId: socket.id,
      type: 'customer',
      ...customerData,
      status: 'waiting',
      joinedAt: new Date(),
      messages: []
    };
    
    activeConnections.set(socket.id, connection);
    pendingConnections.set(socket.id, connection);
    
    // Notify admin about new pending connection
    io.emit('new-pending-connection', connection);
    console.log('Customer joined:', customerData.name);
  });

  // Admin joins
  socket.on('admin-join', (adminData) => {
    const admin = {
      socketId: socket.id,
      type: 'admin',
      ...adminData,
      joinedAt: new Date()
    };
    
    activeConnections.set(socket.id, admin);
    liveAgents.set(socket.id, admin);
    
    // Send all pending connections to admin
    socket.emit('pending-connections', Array.from(pendingConnections.values()));
    console.log('Admin joined:', adminData.name);
  });

  // Admin accepts connection
  socket.on('admin-accept-connection', (customerSocketId) => {
    const customer = activeConnections.get(customerSocketId);
    const admin = activeConnections.get(socket.id);
    
    if (customer && admin) {
      // Update customer status
      customer.status = 'connected';
      customer.assignedAdmin = admin.name;
      customer.assignedAt = new Date();
      
      // Remove from pending
      pendingConnections.delete(customerSocketId);
      
      // Notify both parties
      io.to(customerSocketId).emit('live-agent-connected', {
        agentName: admin.name,
        message: `You're now connected with ${admin.name}! How can I help you today?`
      });
      
      socket.emit('connection-accepted', customer);
      
      console.log(`Admin ${admin.name} connected with customer ${customer.name}`);
    }
  });

  // Handle messages
  socket.on('send-message', (data) => {
    const connection = activeConnections.get(socket.id);
    
    if (connection) {
      const message = {
        id: Date.now(),
        text: data.text,
        sender: connection.type,
        timestamp: new Date(),
        senderName: connection.name
      };
      
      // Store message
      connection.messages = connection.messages || [];
      connection.messages.push(message);
      
      // Route message based on connection type
      if (connection.type === 'customer' && connection.status === 'connected') {
        // Find assigned admin
        const adminEntry = Array.from(liveAgents.entries()).find(([_, admin]) => 
          admin.name === connection.assignedAdmin
        );
        
        if (adminEntry) {
          io.to(adminEntry[0]).emit('new-message', {
            ...message,
            customer: connection.name
          });
        }
      } else if (connection.type === 'admin') {
        // Find customer this admin is talking to
        const customerEntry = Array.from(activeConnections.entries()).find(([_, cust]) => 
          cust.assignedAdmin === connection.name && cust.type === 'customer'
        );
        
        if (customerEntry) {
          io.to(customerEntry[0]).emit('new-message', {
            ...message,
            agentName: connection.name
          });
        }
      }
    }
  });

  // Handle disconnection
  socket.on('disconnect', () => {
    const connection = activeConnections.get(socket.id);
    
    if (connection) {
      if (connection.type === 'customer') {
        pendingConnections.delete(socket.id);
        
        // Notify admin if this was a pending connection
        if (connection.status === 'waiting') {
          io.emit('pending-connection-removed', socket.id);
        }
      } else if (connection.type === 'admin') {
        liveAgents.delete(socket.id);
      }
      
      activeConnections.delete(socket.id);
    }
    
    console.log('User disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Judith Live Agent Server running on port ${PORT}`);
  console.log(`Frontend URL: ${process.env.FRONTEND_URL || 'http://localhost:3000'}`);
});