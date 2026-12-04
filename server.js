const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

let waitingUsers = []; // Danh sách người đang chờ ghép đôi

// Cập nhật số người online cho toàn bộ client
function broadcastOnlineCount() {
    io.emit('online_count', io.engine.clientsCount);
}

io.on('connection', (socket) => {
    socket.lastMsgTime = 0;
    broadcastOnlineCount();

    // 1. Tìm người lạ (nhận nickname, gender, school)
    socket.on('find_partner', (profile) => {
        if (socket.room || waitingUsers.some(u => u.id === socket.id)) return;

        const nickname = (profile?.nickname || '').trim().slice(0, 25) || 'Người lạ ẩn danh';
        const gender = profile?.gender || 'Khác';
        const school = profile?.school || 'Ngẫu nhiên';

        socket.userData = { nickname, gender, school };

        // Tìm người phù hợp trong hàng đợi:
        // Ưu tiên 1: Cùng trường (nếu không chọn Ngẫu nhiên)
        // Ưu tiên 2: Người chọn Ngẫu nhiên hoặc bất kỳ ai nếu mình chọn Ngẫu nhiên
        let matchIndex = -1;
        if (school !== 'Ngẫu nhiên') {
            matchIndex = waitingUsers.findIndex(u => u.userData.school === school);
        }
        if (matchIndex === -1) {
            matchIndex = waitingUsers.findIndex(u => u.userData.school === 'Ngẫu nhiên' || school === 'Ngẫu nhiên');
        }

        if (matchIndex !== -1) {
            const partner = waitingUsers.splice(matchIndex, 1)[0];

            const room = `${partner.id}#${socket.id}`;
            socket.join(room);
            partner.join(room);

            socket.room = room;
            partner.room = room;

            socket.emit('matched', {
                partner: partner.userData,
                message: `Đã ghép đôi với ${partner.userData.nickname} (${partner.userData.school})`
            });

            partner.emit('matched', {
                partner: socket.userData,
                message: `Đã ghép đôi với ${socket.userData.nickname} (${socket.userData.school})`
            });
        } else {
            waitingUsers.push(socket);
            socket.emit('waiting', `Đang tìm bạn tám khu vực ${school}...`);
        }
    });

    // 2. Gửi tin nhắn
    socket.on('send_message', (msg) => {
        if (!socket.room || typeof msg !== 'string') return;

        const now = Date.now();
        if (now - socket.lastMsgTime < 500) {
            return socket.emit('system_warning', 'Bạn gửi hơi nhanh, chậm lại chút nhé!');
        }
        socket.lastMsgTime = now;

        const cleanMsg = msg.trim().slice(0, 500);
        if (!cleanMsg) return;

        socket.to(socket.room).emit('receive_message', cleanMsg);
    });

    // 3. Đang gõ phím
    socket.on('typing', (isTyping) => {
        if (socket.room) {
            socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
        }
    });

    // 4. Rời phòng / Ngắt kết nối
    const handleLeave = () => {
        waitingUsers = waitingUsers.filter(u => u.id !== socket.id);

        if (socket.room) {
            const name = socket.userData?.nickname || 'Người lạ';
            socket.to(socket.room).emit('partner_disconnected', `${name} đã rời phòng trò chuyện.`);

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
        broadcastOnlineCount();
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server đang chạy tại: http://localhost:${PORT}`);
});