const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

let waitingUser = null;

io.on('connection', (socket) => {
    socket.lastMsgTime = 0;
    socket.nickname = 'Người lạ'; // Tên mặc định nếu không nhập

    // 1. Tìm người lạ (nhận thêm tham số nickname từ client)
    socket.on('find_partner', (nickname) => {
        if (socket.room || (waitingUser && waitingUser.id === socket.id)) return;

        // Xử lý làm sạch biệt danh (tối đa 20 ký tự)
        if (typeof nickname === 'string' && nickname.trim().length > 0) {
            socket.nickname = nickname.trim().slice(0, 20);
        } else {
            socket.nickname = 'Người lạ';
        }

        if (waitingUser) {
            const partner = waitingUser;
            waitingUser = null;

            const room = `${partner.id}#${socket.id}`;
            socket.join(room);
            partner.join(room);

            socket.room = room;
            partner.room = room;

            // Gửi riêng tên của đối phương cho từng người
            socket.emit('matched', {
                message: `Đã kết nối với "${partner.nickname}". Hãy gửi lời chào!`,
                partnerName: partner.nickname
            });

            partner.emit('matched', {
                message: `Đã kết nối với "${socket.nickname}". Hãy gửi lời chào!`,
                partnerName: socket.nickname
            });
        } else {
            waitingUser = socket;
            socket.emit('waiting', `Đang tìm kiếm người lạ với tên "${socket.nickname}"...`);
        }
    });

    // 2. Gửi và nhận tin nhắn
    socket.on('send_message', (msg) => {
        if (!socket.room || typeof msg !== 'string') return;

        const now = Date.now();
        if (now - socket.lastMsgTime < 500) {
            return socket.emit('system_warning', 'Bạn thao tác quá nhanh, vui lòng chậm lại!');
        }
        socket.lastMsgTime = now;

        const cleanMsg = msg.trim().slice(0, 500);
        if (!cleanMsg) return;

        socket.to(socket.room).emit('receive_message', cleanMsg);
    });

    // 3. Trạng thái đang gõ phím
    socket.on('typing', (isTyping) => {
        if (socket.room) {
            socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
        }
    });

    // 4. Rời phòng hoặc ngắt kết nối
    const handleLeave = () => {
        if (waitingUser && waitingUser.id === socket.id) {
            waitingUser = null;
        }
        if (socket.room) {
            socket.to(socket.room).emit('partner_disconnected', `${socket.nickname} đã ngắt kết nối.`);
            
            const clients = io.sockets.adapter.rooms.get(socket.room);
            if (clients) {
                for (const clientId of clients) {
                    const clientSocket = io.sockets.sockets.get(clientId);
                    if (clientSocket) {
                        clientSocket.leave(socket.room);
                        clientSocket.room = null;
                    }
                }
            }
            socket.room = null;
        }
    };

    socket.on('leave_chat', handleLeave);
    socket.on('disconnect', handleLeave);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server đang chạy tại: http://localhost:${PORT}`);
});