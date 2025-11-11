const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Store active connections
const pendingConnections = [];
const activeConnections = new Map(); // socketId -> customer data
const adminSockets = new Set();

// Serve admin panel
app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// Serve the main page (if needed)
app.get('/', (req, res) => {
    res.send('Judith Backend Server is Running!');
});

// Socket.io connection handling
io.on('connection', (socket) => {
    console.log('🔗 New connection:', socket.id);

    // Customer joins the queue
    socket.on('customer-join', (customerData) => {
        console.log('👤 Customer joined:', customerData);
        
        const customer = {
            socketId: socket.id,
            name: customerData.name,
            email: customerData.email,
            page: customerData.page,
            joinedAt: new Date(),
            roomId: `room_${socket.id}`
        };
        
        // Add to pending connections
        pendingConnections.push(customer);
        activeConnections.set(socket.id, customer);
        
        // Join their own room
        socket.join(customer.roomId);
        
        // Notify customer
        socket.emit('live-agent-connected', {
            message: "You're in the queue! Judith will be with you shortly.",
            roomId: customer.roomId
        });
        
        // Notify all admins
        adminSockets.forEach(adminSocket => {
            adminSocket.emit('new-pending-connection', customer);
            adminSocket.emit('pending-connections', pendingConnections);
        });
        
        console.log('📢 Notified admins about new customer');
    });

    // Admin joins the dashboard
    socket.on('admin-join', (adminData) => {
        console.log('👩‍💼 Admin joined:', adminData);
        adminSockets.add(socket);
        
        // Send current pending connections to admin
        socket.emit('pending-connections', pendingConnections);
        
        socket.emit('admin-status', {
            message: "Admin dashboard connected",
            pendingCount: pendingConnections.length
        });
    });

    // Admin accepts a customer connection
    socket.on('admin-accept-connection', (customerSocketId) => {
        console.log('🤝 Admin accepting connection:', customerSocketId);
        
        const customer = pendingConnections.find(c => c.socketId === customerSocketId);
        if (customer) {
            // Remove from pending
            const index = pendingConnections.findIndex(c => c.socketId === customerSocketId);
            pendingConnections.splice(index, 1);
            
            // Admin joins customer's room
            socket.join(customer.roomId);
            
            // Notify customer that admin joined
            io.to(customerSocketId).emit('admin-joined', {
                message: "Judith has joined the conversation! You can now chat directly.",
                adminName: "Judith"
            });
            
            // Notify admin
            socket.emit('connection-accepted', customer);
            
            // Update other admins
            adminSockets.forEach(adminSocket => {
                if (adminSocket !== socket) {
                    adminSocket.emit('pending-connections', pendingConnections);
                }
            });
            
            console.log('✅ Admin connected to customer:', customer.name);
        }
    });

    // Send message
    socket.on('send-message', (data) => {
        console.log('📨 Message received:', data);
        
        const customer = activeConnections.get(socket.id);
        const isAdmin = adminSockets.has(socket);
        
        if (isAdmin && data.to) {
            // Admin sending to customer
            io.to(data.to).emit('new-message', {
                text: data.text,
                sender: 'admin',
                senderName: 'Judith',
                timestamp: new Date()
            });
        } else if (customer) {
            // Customer sending to admin
            const messageData = {
                text: data.text,
                sender: 'customer',
                senderName: customer.name,
                timestamp: new Date(),
                roomId: customer.roomId
            };
            
            // Send to all admins in the customer's room
            adminSockets.forEach(adminSocket => {
                if (adminSocket.rooms.has(customer.roomId)) {
                    adminSocket.emit('new-message', messageData);
                }
            });
            
            // Also send to customer (echo)
            socket.emit('new-message', {
                ...messageData,
                sender: 'customer'
            });
        }
    });

    // Handle disconnection
    socket.on('disconnect', () => {
        console.log('🔌 Client disconnected:', socket.id);
        
        // Remove from pending connections
        const pendingIndex = pendingConnections.findIndex(c => c.socketId === socket.id);
        if (pendingIndex !== -1) {
            pendingConnections.splice(pendingIndex, 1);
        }
        
        // Remove from active connections
        activeConnections.delete(socket.id);
        
        // Remove admin
        adminSockets.delete(socket);
        
        // Update all admins
        adminSockets.forEach(adminSocket => {
            adminSocket.emit('pending-connections', pendingConnections);
        });
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📊 Admin panel: http://localhost:${PORT}/admin`);
});