const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Trỏ thư mục chứa giao diện web vào folder 'public'
app.use(express.static(path.join(__dirname, 'public')));

let waitingUser = null; // Lưu socket của người đang đợi ghép đôi

io.on('connection', (socket) => {
    console.log(`[+] Thiết bị kết nối: ${socket.id}`);
    socket.lastMsgTime = 0; // Dùng để chống spam

    // 1. Tìm người lạ
    socket.on('find_partner', () => {
        // Tránh trường hợp 1 người bấm tìm nhiều lần
        if (socket.room || (waitingUser && waitingUser.id === socket.id)) return;

        if (waitingUser) {
            const partner = waitingUser;
            waitingUser = null;

            // Tạo phòng riêng cho 2 người
            const room = `${partner.id}#${socket.id}`;
            socket.join(room);
            partner.join(room);

            socket.room = room;
            partner.room = room;

            io.to(room).emit('matched', 'Đã kết nối với một người lạ. Hãy gửi lời chào!');
        } else {
            waitingUser = socket;
            socket.emit('waiting', 'Đang tìm kiếm người lạ...');
        }
    });

    // 2. Gửi và nhận tin nhắn
    socket.on('send_message', (msg) => {
        if (!socket.room || typeof msg !== 'string') return;

        // Bảo mật: Giới hạn tốc độ gửi (tối đa 1 tin / 500ms) chống spam
        const now = Date.now();
        if (now - socket.lastMsgTime < 500) {
            return socket.emit('system_warning', 'Bạn thao tác quá nhanh, vui lòng chậm lại!');
        }
        socket.lastMsgTime = now;

        // Bảo mật: Cắt ngắn tin nhắn nếu vượt quá 500 ký tự
        const cleanMsg = msg.trim().slice(0, 500);
        if (!cleanMsg) return;

        // Gửi tin nhắn cho người còn lại trong phòng
        socket.to(socket.room).emit('receive_message', cleanMsg);
    });

    // 3. Hiệu ứng "Người lạ đang gõ..."
    socket.on('typing', (isTyping) => {
        if (socket.room) {
            socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
        }
    });

    // 4. Rời phòng hoặc ngắt kết nối mạng
    const handleLeave = () => {
        if (waitingUser && waitingUser.id === socket.id) {
            waitingUser = null;
        }
        if (socket.room) {
            socket.to(socket.room).emit('partner_disconnected', 'Người lạ đã ngắt kết nối.');
            
            // Dọn dẹp trạng thái phòng của người còn lại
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
    socket.on('disconnect', () => {
        handleLeave();
        console.log(`[-] Thiết bị ngắt kết nối: ${socket.id}`);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server đang chạy tại: http://localhost:${PORT}`);
});