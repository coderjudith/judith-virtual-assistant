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

    // Customer joins the queue - UPDATED TO PREVENT DUPLICATES
    socket.on('customer-join', (customerData) => {
        console.log('👤 Customer joined:', customerData);
        
        // Check if customer already exists by email to prevent duplicates
        const existingCustomerIndex = pendingConnections.findIndex(c => 
            c.email === customerData.email || c.socketId === socket.id
        );
        
        if (existingCustomerIndex !== -1) {
            console.log('⚠️ Customer already in queue, updating socket ID');
            // Update the socket ID but keep the same customer data
            pendingConnections[existingCustomerIndex].socketId = socket.id;
            activeConnections.set(socket.id, pendingConnections[existingCustomerIndex]);
            
            // Join their room
            socket.join(pendingConnections[existingCustomerIndex].roomId);
            
            // Notify customer
            socket.emit('live-agent-connected', {
                message: "You're still in the queue! Judith will be with you shortly.",
                roomId: pendingConnections[existingCustomerIndex].roomId
            });
        } else {
            // New customer
            const customer = {
                socketId: socket.id,
                name: customerData.name,
                email: customerData.email,
                page: customerData.page,
                joinedAt: new Date(),
                roomId: `room_${socket.id}_${Date.now()}` // Add timestamp to make unique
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
        }
        
        // Notify all admins - ONLY send the updated list
        adminSockets.forEach(adminSocket => {
            adminSocket.emit('pending-connections', pendingConnections);
        });
        
        console.log('📢 Notified admins about customer. Total pending:', pendingConnections.length);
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
        
        console.log('👥 Total admins connected:', adminSockets.size);
    });

    // Admin accepts a customer connection
    socket.on('admin-accept-connection', (customerSocketId) => {
        console.log('🤝 Admin accepting connection:', customerSocketId);
        
        const customerIndex = pendingConnections.findIndex(c => c.socketId === customerSocketId);
        if (customerIndex !== -1) {
            const customer = pendingConnections[customerIndex];
            
            // Remove from pending
            pendingConnections.splice(customerIndex, 1);
            
            // Admin joins customer's room
            socket.join(customer.roomId);
            
            // Notify customer that admin joined
            io.to(customerSocketId).emit('admin-joined', {
                message: "Judith has joined the conversation! You can now chat directly.",
                adminName: "Judith"
            });
            
            // Notify admin
            socket.emit('connection-accepted', customer);
            
            // Update ALL admins with the new pending list
            adminSockets.forEach(adminSocket => {
                adminSocket.emit('pending-connections', pendingConnections);
            });
            
            console.log('✅ Admin connected to customer:', customer.name);
            console.log('📊 Remaining pending connections:', pendingConnections.length);
        } else {
            console.log('❌ Customer not found in pending connections:', customerSocketId);
        }
    });

    // Send message
    socket.on('send-message', (data) => {
        console.log('📨 Message received from:', socket.id);
        
        const customer = activeConnections.get(socket.id);
        const isAdmin = adminSockets.has(socket);
        
        if (isAdmin && data.to) {
            // Admin sending to customer
            console.log('👨‍💼 Admin sending to customer:', data.to);
            io.to(data.to).emit('new-message', {
                text: data.text,
                sender: 'admin',
                senderName: 'Judith',
                timestamp: new Date()
            });
        } else if (customer) {
            // Customer sending to admin
            console.log('👤 Customer sending message');
            const messageData = {
                text: data.text,
                sender: 'customer',
                senderName: customer.name,
                timestamp: new Date(),
                roomId: customer.roomId
            };
            
            // Send to all admins in the customer's room
            let adminFound = false;
            adminSockets.forEach(adminSocket => {
                if (adminSocket.rooms.has(customer.roomId)) {
                    adminSocket.emit('new-message', messageData);
                    adminFound = true;
                }
            });
            
            if (!adminFound) {
                console.log('⚠️ No admin in room, sending to all admins');
                // If no admin in room, send to all admins
                adminSockets.forEach(adminSocket => {
                    adminSocket.emit('new-message', messageData);
                });
            }
            
            // Also send to customer (echo)
            socket.emit('new-message', {
                ...messageData,
                sender: 'customer'
            });
        } else {
            console.log('❌ Unknown sender:', socket.id);
        }
    });

    // Handle disconnection
    socket.on('disconnect', () => {
        console.log('🔌 Client disconnected:', socket.id);
        
        // Check if it's a customer
        const pendingIndex = pendingConnections.findIndex(c => c.socketId === socket.id);
        if (pendingIndex !== -1) {
            console.log('🗑️ Removing customer from pending:', pendingConnections[pendingIndex].name);
            pendingConnections.splice(pendingIndex, 1);
        }
        
        // Remove from active connections
        if (activeConnections.has(socket.id)) {
            console.log('🗑️ Removing from active connections');
            activeConnections.delete(socket.id);
        }
        
        // Remove admin
        if (adminSockets.has(socket)) {
            console.log('🗑️ Removing admin');
            adminSockets.delete(socket);
        }
        
        // Update all admins if there are any changes
        if (pendingIndex !== -1 || adminSockets.has(socket)) {
            adminSockets.forEach(adminSocket => {
                adminSocket.emit('pending-connections', pendingConnections);
            });
            console.log('📢 Updated admins about disconnection');
        }
        
        console.log('📊 Remaining - Pending:', pendingConnections.length, 'Admins:', adminSockets.size);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
    console.log(`📊 Admin panel: http://localhost:${PORT}/admin`);
});