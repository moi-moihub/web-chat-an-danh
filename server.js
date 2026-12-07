const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

// Kết nối MongoDB Atlas thông qua biến môi trường MONGO_URI
const MONGO_URI = process.env.MONGO_URI || '';
if (MONGO_URI) {
    mongoose.connect(MONGO_URI)
        .then(() => {
            console.log('✅ Đã kết nối thành công tới MongoDB Atlas!');
            loadDataFromMongo();
        })
        .catch(err => console.error('❌ Lỗi kết nối MongoDB:', err.message));
} else {
    console.log('⚠️ Chưa cấu hình MONGO_URI, dữ liệu tạm thời lưu trên RAM.');
}

const UserSchema = new mongoose.Schema({
    userId: { type: String, unique: true, required: true },
    name: String,
    streak: { type: Number, default: 0 },
    friends: [String],
    history: [{
        points: Number,
        isWin: Boolean,
        isLoss: Boolean,
        gameType: String,
        ts: Number
    }]
});

const UserModel = mongoose.model('User', UserSchema);

// Tải dữ liệu cũ từ MongoDB vào RAM khi server vừa khởi động
async function loadDataFromMongo() {
    try {
        const allDocs = await UserModel.find({});
        for (const doc of allDocs) {
            userStats.set(doc.userId, {
                userId: doc.userId,
                name: doc.name,
                streak: doc.streak || 0,
                history: doc.history || []
            });
            if (doc.friends && doc.friends.length > 0) {
                userFriends.set(doc.userId, new Set(doc.friends));
            }
        }
        console.log(`📦 Đã khôi phục ${allDocs.length} hồ sơ người chơi từ MongoDB.`);
    } catch (err) {
        console.error('Lỗi tải dữ liệu từ MongoDB:', err);
    }
}

// Hàm lưu đồng bộ 1 người chơi xuống MongoDB
async function saveUserToMongo(userId) {
    if (!MONGO_URI || mongoose.connection.readyState !== 1 || !userId) return;
    try {
        const stat = userStats.get(userId);
        const friendSet = userFriends.get(userId);
        if (!stat) return;

        await UserModel.findOneAndUpdate(
            { userId },
            {
                userId,
                name: stat.name,
                streak: stat.streak,
                friends: friendSet ? Array.from(friendSet) : [],
                history: stat.history.slice(-200) // Giữ 200 trận gần nhất để tối ưu dung lượng
            },
            { upsert: true, new: true }
        );
    } catch (err) {
        console.error('Lỗi lưu user xuống MongoDB:', err.message);
    }
}

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// Nạp từ điển tiếng Việt 2 tiếng vào Set + mảng dự phòng để random từ mở đầu
const validDictionary = new Set();
let dictionaryArray = [];
try {
    const dictPath = path.join(__dirname, 'vietnamese-words.txt');
    if (fs.existsSync(dictPath)) {
        const rawData = fs.readFileSync(dictPath, 'utf8');
        rawData.split(/\r?\n/).forEach(line => {
            const word = line.trim().toLowerCase().replace(/\s+/g, ' ');
            if (word.split(' ').length === 2) {
                validDictionary.add(word);
            }
        });
        dictionaryArray = Array.from(validDictionary);
        console.log(`Đã nạp ${validDictionary.size} từ tiếng Việt hợp lệ vào từ điển.`);
    }
} catch (err) {
    console.error('Lỗi đọc file từ điển:', err);
}

let waitingUsers = [];
const waitingArenaQueues = {
    word_chain: [],
    caro: [],
    king_vn: []
};

const roomGames = new Map();
const roomLikes = new Map();
const onlineUsers = new Map(); // userId -> { socketId, nickname }
const userFriends = new Map(); // userId -> Set(friendUserId)
const userStats = new Map();   // userId -> { userId, name, streak, history: [] }

let weeklyTopic = {
    question: 'Điều gì khiến bạn vui nhất trong tuần này? Chia sẻ ẩn danh cùng mọi người nhé!',
    updatedBy: 'SonNamChill',
    updatedAt: 'Tuần này'
};
const communityMessages = [];

const icebreakerQuestions = [
    'Nếu chỉ được ăn duy nhất 1 món trong suốt 1 năm, bạn chọn món gì?',
    'Kể một pha quê độ nhớ đời nhất thời đi học của bạn đi!',
    'Nếu trúng Vietlott 50 tỷ tối nay, việc đầu tiên sáng mai bạn làm là gì?',
    'Bạn thuộc team "ngủ nướng đến trưa" hay "dậy sớm tập thể dục"?',
    'Bộ phim hoặc bài hát nào khiến bạn nghe/xem đi xem lại không chán?',
    'Kỹ năng vô dụng nhất nhưng bạn lại làm rất giỏi là gì?',
    'Nếu được quay lại năm 16 tuổi và nhắn cho bản thân 1 câu, bạn sẽ nói gì?',
    'Trà sữa full topping hay Cà phê đen không đường?'
];

const starterWords = [
    'học sinh', 'thanh xuân', 'trà sữa', 'bầu trời', 'cà phê',
    'tình yêu', 'âm nhạc', 'mùa hè', 'bánh mì', 'ngôi sao',
    'hạnh phúc', 'giấc mơ', 'thời gian', 'kỷ niệm', 'biển xanh',
    'ánh nắng', 'cơn mưa', 'con đường', 'ngọn gió', 'bông hoa',
    'cánh chim', 'dòng sông', 'ngọn núi', 'mặt trăng', 'bình minh',
    'hoàng hôn', 'thành phố', 'quê hương', 'gia đình', 'bạn bè',
    'trường học', 'thầy cô', 'sách vở', 'bút chì', 'máy tính',
    'điện thoại', 'đồng hồ', 'xe đạp', 'máy bay', 'tàu hỏa',
    'công viên', 'rạp phim', 'nhà hàng', 'siêu thị', 'bệnh viện',
    'bác sĩ', 'kỹ sư', 'giáo viên', 'ca sĩ', 'diễn viên',
    'họa sĩ', 'nhà văn', 'thể thao', 'bóng đá', 'cầu lông',
    'bơi lội', 'du lịch', 'khám phá', 'phiêu lưu', 'tự do',
    'hy vọng', 'niềm tin', 'nụ cười', 'nước mắt', 'tương lai'
];

function getRandomStarterWord() {
    if (dictionaryArray.length > 50) {
        return dictionaryArray[Math.floor(Math.random() * dictionaryArray.length)];
    }
    return starterWords[Math.floor(Math.random() * starterWords.length)];
}

const kingVietnameseWords = [
    'thanh xuân', 'trà sữa', 'bánh tráng trộn', 'cà phê sữa', 'học sinh',
    'phi hành gia', 'đồng hồ cát', 'bầu trời đêm', 'mùa hè xanh', 'tình bạn',
    'ngôi sao băng', 'giấc mơ trưa', 'kỷ niệm xưa', 'thành phố', 'ánh dương',
    'mặt trời mọc', 'cơn mưa rào', 'bánh mì nướng', 'trà chanh', 'mùa thu vàng',
    'cánh đồng lúa', 'dòng sông xanh', 'ngọn hải đăng', 'bầu trời sao', 'gió mùa thu'
];

function isNightOwlHour() {
    const hour = new Date().getHours();
    return hour >= 21 || hour < 1;
}

function getMultiplier() {
    return isNightOwlHour() ? 2 : 1;
}

function ensureUserRecord(userId, nickname) {
    const cleanName = (nickname || '').trim().slice(0, 25) || 'Người chơi ẩn danh';
    if (!userStats.has(userId)) {
        userStats.set(userId, { userId, name: cleanName, streak: 0, history: [] });
    } else if (nickname) {
        userStats.get(userId).name = cleanName;
    }
    return userStats.get(userId);
}

function addScore(userId, nickname, basePoints, isWin = false, gameType = 'word_chain') {
    if (!userId) return 0;
    const record = ensureUserRecord(userId, nickname);
    const earned = basePoints * getMultiplier();
    record.history.push({ points: earned, isWin, isLoss: false, gameType, ts: Date.now() });
    if (isWin) record.streak += 1;
    saveUserToMongo(userId);
    return earned;
}

function recordLoss(userId, nickname, gameType = 'word_chain') {
    if (!userId) return;
    const record = ensureUserRecord(userId, nickname);
    record.history.push({ points: 0, isWin: false, isLoss: true, gameType, ts: Date.now() });
    record.streak = 0;
    saveUserToMongo(userId);
}

function getTimeThreshold(timeframe) {
    const now = new Date();
    if (timeframe === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    if (timeframe === 'week') {
        const day = now.getDay();
        const diff = now.getDate() - day + (day === 0 ? -6 : 1);
        return new Date(now.getFullYear(), now.getMonth(), diff).getTime();
    }
    if (timeframe === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    return 0;
}

function buildRankingsForTimeframe(timeframe, requestUserId = null) {
    const minTs = getTimeThreshold(timeframe);
    const computed = [];

    for (const user of userStats.values()) {
        const filteredEvents = user.history.filter(e => e.ts >= minTs);
        if (filteredEvents.length === 0 && timeframe !== 'all') continue;

        let score = 0, wins = 0, played = 0;
        const games = { word_chain: 0, caro: 0, king_vn: 0 };

        for (const ev of filteredEvents) {
            score += ev.points;
            if (games[ev.gameType] !== undefined) games[ev.gameType] += ev.points;
            if (ev.isWin) { wins += 1; played += 1; }
            if (ev.isLoss) { played += 1; }
        }

        if (score > 0 || played > 0) {
            const onlineEntry = onlineUsers.get(user.userId);
            const isActuallyOnline = Boolean(onlineEntry && io.sockets.sockets.has(onlineEntry.socketId));
            computed.push({
                userId: user.userId,
                name: user.name,
                score,
                wins,
                played,
                streak: user.streak,
                games,
                online: isActuallyOnline
            });
        }
    }

    const overall = [...computed]
        .sort((a, b) => b.score - a.score || b.wins - a.wins)
        .slice(0, 10)
        .map(u => ({ ...u, displayScore: u.score }));

    const byGame = (type) => [...computed]
        .filter(u => (u.games[type] || 0) > 0)
        .sort((a, b) => b.games[type] - a.games[type])
        .slice(0, 10)
        .map(u => ({ ...u, displayScore: u.games[type] }));

    let myRank = null;
    if (requestUserId) {
        const sortedAll = [...computed].sort((a, b) => b.score - a.score || b.wins - a.wins);
        const idx = sortedAll.findIndex(u => u.userId === requestUserId);
        if (idx !== -1) myRank = { rank: idx + 1, ...sortedAll[idx] };
    }

    return { timeframe, overall, word_chain: byGame('word_chain'), caro: byGame('caro'), king_vn: byGame('king_vn'), myRank };
}

function getUserBadge(userId) {
    if (!userId) return '🌱 Tân Binh Chill';
    const allTime = buildRankingsForTimeframe('all');
    const rankIndex = allTime.overall.findIndex(u => u.userId === userId);
    const myEntry = allTime.overall[rankIndex];
    const rawUser = userStats.get(userId);

    if (rankIndex === 0 && myEntry && myEntry.score > 0) return '👑 Kẻ Thống Trị #1';
    if (rankIndex > 0 && rankIndex < 3 && myEntry && myEntry.score > 0) return '🥈 Top 3 Thống Trị';
    if (rawUser && rawUser.streak >= 3) return `🔥 Chuỗi thắng ${rawUser.streak}`;
    if (myEntry && myEntry.score >= 50) return '⭐ Chiến Thần Mini-game';
    if (myEntry && myEntry.score > 0) return `⚡ Tân Binh (${myEntry.score}đ)`;
    return '🌱 Tân Binh Chill';
}

function emitFriendsListToUser(userId) {
    const info = onlineUsers.get(userId);
    if (!info) return;
    const targetSocket = io.sockets.sockets.get(info.socketId);
    if (!targetSocket) return;

    const friendIds = Array.from(userFriends.get(userId) || []);
    const list = friendIds.map(fId => {
        const fOnline = onlineUsers.get(fId);
        const isActuallyOnline = Boolean(fOnline && io.sockets.sockets.has(fOnline.socketId));
        const fStat = userStats.get(fId);
        return {
            userId: fId,
            nickname: fOnline?.nickname || fStat?.name || 'Bạn ẩn danh',
            online: isActuallyOnline,
            badge: getUserBadge(fId)
        };
    });
    targetSocket.emit('friends_list_data', list);
}

setInterval(() => {
    io.emit('online_count', io.engine.clientsCount);
}, 5000);

// ================= KHỞI TẠO CÁC MINI-GAME =================
function initWordChainGame(room, firstTurnId, starterName, isChallengeMode = false) {
    const firstWord = getRandomStarterWord();
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const WORD_TURN_TIME = 15000; // 15 giây mỗi lượt
    const gameState = {
        type: 'word_chain',
        currentWord: firstWord,
        usedWords: new Set([firstWord]),
        turnId: firstTurnId,
        isChallengeMode,
        timer: null,
        deadline: 0
    };

    const resetTurnTimer = () => {
        if (gameState.timer) clearTimeout(gameState.timer);
        gameState.deadline = Date.now() + WORD_TURN_TIME;
        gameState.timer = setTimeout(() => {
            const loserSocket = io.sockets.sockets.get(gameState.turnId);
            const winnerId = clients.find(id => id !== gameState.turnId);
            const winnerSocket = io.sockets.sockets.get(winnerId);

            const winnerName = winnerSocket?.userData?.nickname || 'Đối phương';
            const loserName = loserSocket?.userData?.nickname || 'Người chơi';

            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserName, 'word_chain');
            }
            const pts = winnerSocket?.userData?.userId
                ? addScore(winnerSocket.userData.userId, winnerName, 30, true, 'word_chain')
                : 30;

            io.to(room).emit('word_chain_ended', {
                reason: `⏰ Hết 15 giây! ${loserName} thua cuộc. ${winnerName} thắng (+${pts} điểm)!`,
                gameType: 'word_chain',
                isChallengeMode
            });
            roomGames.delete(room);
        }, WORD_TURN_TIME);
    };

    gameState.resetTurnTimer = resetTurnTimer;
    roomGames.set(room, gameState);
    resetTurnTimer();

    io.to(room).emit('word_chain_started', {
        word: firstWord,
        turnId: firstTurnId,
        starterName,
        isChallengeMode,
        deadline: gameState.deadline
    });
}

function initCaroGame(room, firstTurnId, starterName, isChallengeMode = false) {
    const size = 30; // Bàn cờ Caro 30x30 (900 ô)
    const board = Array(size * size).fill(null);
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const symbols = {};
    symbols[firstTurnId] = 'X';
    const secondId = clients.find(id => id !== firstTurnId);
    symbols[secondId] = 'O';

    const CARO_TURN_TIME = 20000; // 20 giây mỗi nước đi
    const gameState = {
        type: 'caro',
        size,
        board,
        turnId: firstTurnId,
        symbols,
        isChallengeMode,
        timer: null,
        deadline: 0
    };

    const resetCaroTimer = () => {
        if (gameState.timer) clearTimeout(gameState.timer);
        gameState.deadline = Date.now() + CARO_TURN_TIME;
        gameState.timer = setTimeout(() => {
            const loserSocket = io.sockets.sockets.get(gameState.turnId);
            const winnerId = clients.find(id => id !== gameState.turnId);
            const winnerSocket = io.sockets.sockets.get(winnerId);

            const winnerName = winnerSocket?.userData?.nickname || 'Đối phương';
            const loserName = loserSocket?.userData?.nickname || 'Người chơi';

            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserName, 'caro');
            }
            const pts = winnerSocket?.userData?.userId
                ? addScore(winnerSocket.userData.userId, winnerName, 35, true, 'caro')
                : 35;

            io.to(room).emit('caro_ended', {
                reason: `⏰ Hết 20 giây suy nghĩ! ${loserName} thua cuộc. ${winnerName} thắng Cờ Caro (+${pts} điểm)!`,
                gameType: 'caro',
                isChallengeMode
            });
            roomGames.delete(room);
        }, CARO_TURN_TIME);
    };

    gameState.resetCaroTimer = resetCaroTimer;
    roomGames.set(room, gameState);
    resetCaroTimer();

    io.to(room).emit('caro_started', {
        size,
        turnId: firstTurnId,
        symbols,
        starterName,
        isChallengeMode,
        deadline: gameState.deadline
    });
}

function checkCaroWin(board, size, index, symbol) {
    const r = Math.floor(index / size);
    const c = index % size;
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];

    for (const [dr, dc] of dirs) {
        let count = 1;
        for (let step = 1; step < 5; step++) {
            const nr = r + dr * step, nc = c + dc * step;
            if (nr < 0 || nr >= size || nc < 0 || nc >= size || board[nr * size + nc] !== symbol) break;
            count++;
        }
        for (let step = 1; step < 5; step++) {
            const nr = r - dr * step, nc = c - dc * step;
            if (nr < 0 || nr >= size || nc < 0 || nc >= size || board[nr * size + nc] !== symbol) break;
            count++;
        }
        if (count >= 5) return true;
    }
    return false;
}

function initKingVietnameseGame(room, starterName, isChallengeMode = false) {
    const answer = kingVietnameseWords[Math.floor(Math.random() * kingVietnameseWords.length)];
    const chars = answer.replace(/\s+/g, '').split('');
    for (let i = chars.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const scrambled = chars.join(' / ');

    const KING_VN_TIME = 60000; // Giới hạn 1 phút (60 giây)
    const deadline = Date.now() + KING_VN_TIME;

    const timer = setTimeout(() => {
        io.to(room).emit('king_vn_ended', {
            reason: `⏰ Hết 1 phút! Không ai giải được câu này. Đáp án đúng là: "${answer.toUpperCase()}"!`,
            gameType: 'king_vn',
            isChallengeMode
        });
        roomGames.delete(room);
    }, KING_VN_TIME);

    roomGames.set(room, {
        type: 'king_vn',
        answer,
        isChallengeMode,
        timer,
        deadline
    });

    io.to(room).emit('king_vn_started', {
        scrambled,
        starterName,
        isChallengeMode,
        deadline
    });
}

// ================= SOCKET.IO HANDLERS =================
io.on('connection', (socket) => {
    socket.lastMsgTime = 0;
    socket.emit('online_count', io.engine.clientsCount);
    socket.emit('leaderboard_data', buildRankingsForTimeframe('today'));
    socket.emit('community_init', { topic: weeklyTopic, messages: communityMessages });

    socket.on('register_user', (data) => {
        const userId = data?.userId;
        const nickname = (data?.nickname || '').trim().slice(0, 25) || 'Người chơi ẩn danh';
        if (!userId) return;

        socket.myUserId = userId;
        socket.myNickname = nickname;
        onlineUsers.set(userId, { socketId: socket.id, nickname });
        ensureUserRecord(userId, nickname);

        socket.emit('my_badge_data', getUserBadge(userId));
        emitFriendsListToUser(userId);
    });

    socket.on('get_friends', () => {
        if (socket.myUserId) emitFriendsListToUser(socket.myUserId);
    });

    socket.on('get_leaderboard', (data) => {
        const tf = data?.timeframe || 'today';
        const uid = data?.userId || socket.myUserId;
        socket.emit('leaderboard_data', buildRankingsForTimeframe(tf, uid));
    });

    // --- LỜI MỜI TRỰC TIẾP ---
    socket.on('send_direct_invite', (data) => {
        const { targetUserId, mode } = data;
        const target = onlineUsers.get(targetUserId);

        if (!target || !io.sockets.sockets.has(target.socketId)) {
            onlineUsers.delete(targetUserId);
            return socket.emit('toast_notice', '😴 Người chơi này hiện đang Offline!');
        }
        if (targetUserId === socket.myUserId) {
            return socket.emit('toast_notice', '😅 Không thể tự thách đấu chính mình!');
        }
        if (socket.room) {
            return socket.emit('toast_notice', '⚠️ Bạn đang ở trong một phòng khác rồi!');
        }

        const targetSocket = io.sockets.sockets.get(target.socketId);
        if (!targetSocket || targetSocket.room) {
            return socket.emit('toast_notice', '⏳ Người chơi này đang bận trong một phòng khác!');
        }

        targetSocket.emit('receive_direct_invite', {
            fromUserId: socket.myUserId,
            fromNickname: socket.myNickname || 'Cao thủ ẩn danh',
            fromBadge: getUserBadge(socket.myUserId),
            mode
        });
        socket.emit('toast_notice', `📨 Đã gửi lời mời tới ${target.nickname}, đang chờ phản hồi...`);
    });

    socket.on('respond_direct_invite', (data) => {
        const { fromUserId, mode, accepted } = data;
        const sender = onlineUsers.get(fromUserId);
        if (!sender) return;

        const senderSocket = io.sockets.sockets.get(sender.socketId);
        if (!senderSocket) return;

        if (!accepted) {
            return senderSocket.emit('toast_notice', `❌ ${socket.myNickname} đã từ chối lời mời của bạn.`);
        }
        if (socket.room || senderSocket.room) {
            return socket.emit('toast_notice', '⚠️ Một trong hai người đã vào phòng khác.');
        }

        const room = `direct_${mode}_${fromUserId}#${socket.myUserId}`;
        socket.join(room);
        senderSocket.join(room);
        socket.room = room;
        senderSocket.room = room;

        socket.userData = {
            userId: socket.myUserId,
            nickname: socket.myNickname,
            gender: 'Bạn bè',
            school: 'Phòng riêng',
            badge: getUserBadge(socket.myUserId)
        };
        senderSocket.userData = {
            userId: fromUserId,
            nickname: sender.nickname,
            gender: 'Bạn bè',
            school: 'Phòng riêng',
            badge: getUserBadge(fromUserId)
        };

        if (mode === 'chat') {
            roomLikes.set(room, new Set([socket.id, senderSocket.id]));
            socket.emit('matched', { partner: senderSocket.userData, message: `💞 Đã kết nối phòng riêng với ${sender.nickname}!` });
            senderSocket.emit('matched', { partner: socket.userData, message: `💞 ${socket.myNickname} đã đồng ý! Bắt đầu trò chuyện nhé.` });
        } else {
            socket.emit('arena_matched', { gameType: mode, partnerName: sender.nickname, partnerBadge: senderSocket.userData.badge });
            senderSocket.emit('arena_matched', { gameType: mode, partnerName: socket.myNickname, partnerBadge: socket.userData.badge });

            if (mode === 'word_chain') initWordChainGame(room, senderSocket.id, 'Hệ thống', true);
            else if (mode === 'caro') initCaroGame(room, senderSocket.id, 'Hệ thống', true);
            else if (mode === 'king_vn') initKingVietnameseGame(room, 'Hệ thống', true);
        }
    });

    // --- CHAT CỘNG ĐỒNG ---
    socket.on('send_community_msg', (data) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 500) return;
        socket.lastMsgTime = now;

        const text = (data?.text || '').trim().slice(0, 400);
        if (!text) return;

        const nickname = (data?.nickname || '').trim().slice(0, 25) || 'Ẩn danh';
        const userId = data?.userId || socket.myUserId || socket.id;
        const badge = getUserBadge(userId);
        const timeStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

        const msgObj = { id: socket.id, nickname, badge, text, time: timeStr };
        communityMessages.push(msgObj);
        if (communityMessages.length > 50) communityMessages.shift();
        io.emit('new_community_msg', msgObj);
    });

    socket.on('update_weekly_question', (data) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 1000) return;
        socket.lastMsgTime = now;

        const newQuestion = (data?.question || '').trim().slice(0, 200);
        if (!newQuestion) return;

        const author = (data?.nickname || '').trim().slice(0, 25) || 'Thành viên ẩn danh';
        const timeStr = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });

        weeklyTopic = { question: newQuestion, updatedBy: author, updatedAt: `Lúc ${timeStr}` };
        io.emit('weekly_question_updated', weeklyTopic);

        const sysMsg = { isSystem: true, text: `📢 ${author} vừa cập nhật câu hỏi tuần mới: "${newQuestion}"` };
        communityMessages.push(sysMsg);
        if (communityMessages.length > 50) communityMessages.shift();
        io.emit('new_community_msg', sysMsg);
    });

    // --- GHÉP ĐÔI CHAT 1-1 ---
    socket.on('find_partner', (profile) => {
        if (socket.room || waitingUsers.some(u => u.id === socket.id)) return;

        const userId = profile?.userId || socket.myUserId || socket.id;
        const nickname = (profile?.nickname || '').trim().slice(0, 25) || 'Người lạ ẩn danh';
        const gender = profile?.gender || 'Khác';
        const school = profile?.school || 'Ngẫu nhiên';
        const badge = getUserBadge(userId);

        socket.userData = { userId, nickname, gender, school, badge };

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
            roomLikes.set(room, new Set());

            const nightNote = isNightOwlHour() ? ' [🌙 Giờ Cú Đêm x2 điểm]' : '';

            socket.emit('matched', {
                partner: partner.userData,
                message: `Đã ghép đôi với ${partner.userData.nickname} (${partner.userData.school})${nightNote}`
            });

            partner.emit('matched', {
                partner: socket.userData,
                message: `Đã ghép đôi với ${socket.userData.nickname} (${socket.userData.school})${nightNote}`
            });
        } else {
            waitingUsers.push(socket);
            socket.emit('waiting', `Đang tìm bạn tám hệ ${school}...`);
        }
    });

    // --- THẺ PHÁ BĂNG & KẾT BẠN ---
    socket.on('draw_icebreaker', () => {
        if (!socket.room) return;
        const q = icebreakerQuestions[Math.floor(Math.random() * icebreakerQuestions.length)];
        const sender = socket.userData?.nickname || 'Người lạ';
        io.to(socket.room).emit('icebreaker_card', { question: q, sender });
    });

    socket.on('toggle_heart', () => {
        if (!socket.room) return;
        const likes = roomLikes.get(socket.room);
        if (!likes) return;

        if (likes.has(socket.id)) {
            likes.delete(socket.id);
            socket.emit('heart_status', { liked: false, mutual: false });
        } else {
            likes.add(socket.id);
            if (likes.size >= 2) {
                const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
                if (clients.length >= 2) {
                    const s1 = io.sockets.sockets.get(clients[0]);
                    const s2 = io.sockets.sockets.get(clients[1]);
                    const u1 = s1?.userData?.userId;
                    const u2 = s2?.userData?.userId;
                    if (u1 && u2 && u1 !== u2) {
                        if (!userFriends.has(u1)) userFriends.set(u1, new Set());
                        if (!userFriends.has(u2)) userFriends.set(u2, new Set());
                        userFriends.get(u1).add(u2);
                        userFriends.get(u2).add(u1);
                        emitFriendsListToUser(u1);
                        emitFriendsListToUser(u2);
                        saveUserToMongo(u1);
                        saveUserToMongo(u2);
                    }
                }

                io.to(socket.room).emit('heart_status', { liked: true, mutual: true });
                io.to(socket.room).emit('system_notice', '💞 Cả hai đã trở thành Bạn Bè! Đã lưu vào Danh sách bạn bè & mở khóa gửi link.');
            } else {
                socket.emit('heart_status', { liked: true, mutual: false });
            }
        }
    });

    // --- NHẮN TIN 1-1 ---
    socket.on('send_message', (msg) => {
        if (!socket.room || typeof msg !== 'string') return;
        const now = Date.now();
        if (now - socket.lastMsgTime < 400) return;
        socket.lastMsgTime = now;

        const cleanMsg = msg.trim().slice(0, 500);
        if (!cleanMsg) return;

        const activeGame = roomGames.get(socket.room);
        if (activeGame && activeGame.type === 'king_vn' && !activeGame.isChallengeMode) {
            if (cleanMsg.toLowerCase() === activeGame.answer) {
                if (activeGame.timer) clearTimeout(activeGame.timer);
                const winnerName = socket.userData?.nickname || 'Người lạ';
                const winnerId = socket.userData?.userId || socket.id;
                const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
                const loserSocket = io.sockets.sockets.get(clients.find(id => id !== socket.id));

                if (loserSocket?.userData?.userId) {
                    recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname, 'king_vn');
                }
                const pts = addScore(winnerId, winnerName, 25, true, 'king_vn');

                io.to(socket.room).emit('king_vn_ended', {
                    reason: `🎉 Chính xác! Đáp án là "${activeGame.answer.toUpperCase()}". ${winnerName} giành chiến thắng (+${pts} điểm)!`,
                    gameType: 'king_vn',
                    isChallengeMode: false
                });
                roomGames.delete(socket.room);
                return;
            }
        }

        const likes = roomLikes.get(socket.room);
        const isUnlocked = likes && likes.size >= 2;
        const hasLink = /(http|https|www\.|\.com|\.vn|facebook|fb\.com|zalo|instagram|t\.me|@)/i.test(cleanMsg);

        if (!isUnlocked && hasLink) {
            return socket.emit('system_notice', '🔒 Tính năng gửi link đang khóa. Bấm "💖 Kết bạn" ở góc trên — nếu cả 2 cùng bấm sẽ tự động mở khóa!');
        }

        socket.to(socket.room).emit('receive_message', cleanMsg);
    });

    // --- CHAT TRỰC TIẾP TRÊN ĐẤU TRƯỜNG ---
    socket.on('send_arena_chat', (msg) => {
        if (!socket.room || typeof msg !== 'string') return;
        const now = Date.now();
        if (now - socket.lastMsgTime < 400) return;
        socket.lastMsgTime = now;

        const cleanMsg = msg.trim().slice(0, 300);
        if (!cleanMsg) return;

        const senderName = socket.userData?.nickname || socket.myNickname || 'Người chơi';
        io.to(socket.room).emit('receive_arena_chat', {
            senderId: socket.id,
            senderName,
            text: cleanMsg
        });
    });

    socket.on('typing', (isTyping) => {
        if (socket.room) socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
    });

    // --- ĐẤU TRƯỜNG VUA TRÒ CHƠI ---
    socket.on('find_arena_match', (data) => {
        const gameType = data?.gameType || 'word_chain';
        if (!waitingArenaQueues[gameType]) return;
        if (socket.room || waitingArenaQueues[gameType].some(u => u.id === socket.id)) return;

        const userId = data?.userId || socket.myUserId || socket.id;
        const nickname = (data?.nickname || '').trim().slice(0, 25) || 'Cao thủ ẩn danh';
        const badge = getUserBadge(userId);
        socket.userData = { userId, nickname, gender: 'Thách đấu', school: 'Đấu trường', badge };

        const queue = waitingArenaQueues[gameType];
        if (queue.length > 0) {
            const partner = queue.shift();
            const room = `arena_${gameType}_${partner.id}#${socket.id}`;
            socket.join(room);
            partner.join(room);
            socket.room = room;
            partner.room = room;

            socket.emit('arena_matched', {
                gameType,
                partnerName: partner.userData.nickname,
                partnerBadge: partner.userData.badge
            });
            partner.emit('arena_matched', {
                gameType,
                partnerName: socket.userData.nickname,
                partnerBadge: socket.userData.badge
            });

            if (gameType === 'word_chain') initWordChainGame(room, partner.id, 'Hệ thống', true);
            else if (gameType === 'caro') initCaroGame(room, partner.id, 'Hệ thống', true);
            else if (gameType === 'king_vn') initKingVietnameseGame(room, 'Hệ thống', true);
        } else {
            queue.push(socket);
            const names = { word_chain: 'Nối Từ', caro: 'Cờ Caro', king_vn: 'Vua Tiếng Việt' };
            socket.emit('arena_waiting', `Đang tìm đối thủ thách đấu môn ${names[gameType]}...`);
        }
    });

    // Nút Chơi lại trên Đấu trường
    socket.on('play_again_arena', (gameType) => {
        if (!socket.room) {
            return socket.emit('toast_notice', '⚠️ Đối phương đã rời phòng, hãy tìm trận mới!');
        }
        if (roomGames.has(socket.room)) {
            return socket.emit('toast_notice', 'Trận đấu vẫn đang diễn ra!');
        }

        const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
        if (clients.length < 2) {
            return socket.emit('toast_notice', '⚠️ Đối phương đã thoát phòng, không thể chơi lại!');
        }

        const opponentId = clients.find(id => id !== socket.id);
        const starterName = socket.userData?.nickname || 'Người chơi';

        io.to(socket.room).emit('arena_rematch_started', { gameType, starterName });

        if (gameType === 'word_chain') initWordChainGame(socket.room, opponentId, starterName, true);
        else if (gameType === 'caro') initCaroGame(socket.room, socket.id, starterName, true);
        else if (gameType === 'king_vn') initKingVietnameseGame(socket.room, starterName, true);
    });

    socket.on('submit_arena_kingvn', (rawGuess) => {
        if (!socket.room || typeof rawGuess !== 'string') return;
        const game = roomGames.get(socket.room);
        if (!game || game.type !== 'king_vn') return;

        const cleanGuess = rawGuess.trim().toLowerCase().replace(/\s+/g, ' ');
        const playerName = socket.userData?.nickname || 'Người chơi';
        const playerId = socket.userData?.userId || socket.id;

        if (cleanGuess === game.answer) {
            if (game.timer) clearTimeout(game.timer);
            const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
            const loserSocket = io.sockets.sockets.get(clients.find(id => id !== socket.id));
            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname, 'king_vn');
            }

            const pts = addScore(playerId, playerName, 25, true, 'king_vn');
            io.to(socket.room).emit('king_vn_ended', {
                reason: `🎉 Chính xác! Đáp án là "${game.answer.toUpperCase()}". ${playerName} chiến thắng (+${pts} điểm)!`,
                gameType: 'king_vn',
                isChallengeMode: game.isChallengeMode
            });
            roomGames.delete(socket.room);
        } else {
            io.to(socket.room).emit('arena_kingvn_wrong', { playerName, guess: cleanGuess });
        }
    });

    // --- MINI-GAME TRONG PHÒNG CHAT ---
    socket.on('start_minigame', (gameType) => {
        let activeRoom = socket.room;
        if (!activeRoom) {
            for (const r of socket.rooms) {
                if (r !== socket.id) { activeRoom = r; socket.room = r; break; }
            }
        }
        if (!activeRoom || roomGames.has(activeRoom)) return;

        const clients = Array.from(io.sockets.adapter.rooms.get(activeRoom) || []);
        if (clients.length < 2) return;
        const opponentId = clients.find(id => id !== socket.id);
        const starterName = socket.userData?.nickname || 'Người lạ';

        if (gameType === 'word_chain') initWordChainGame(activeRoom, opponentId, starterName, false);
        else if (gameType === 'caro') initCaroGame(activeRoom, socket.id, starterName, false);
        else if (gameType === 'king_vn') initKingVietnameseGame(activeRoom, starterName, false);
    });

    socket.on('caro_move', (index) => {
        if (!socket.room) return;
        const game = roomGames.get(socket.room);
        if (!game || game.type !== 'caro') return;
        if (game.turnId !== socket.id) return;
        if (index < 0 || index >= game.board.length || game.board[index] !== null) return;

        const symbol = game.symbols[socket.id];
        game.board[index] = symbol;

        const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
        const nextTurnId = clients.find(id => id !== socket.id);
        game.turnId = nextTurnId;

        if (checkCaroWin(game.board, game.size, index, symbol)) {
            if (game.timer) clearTimeout(game.timer);
            io.to(socket.room).emit('caro_update', { index, symbol, turnId: nextTurnId, isChallengeMode: game.isChallengeMode, deadline: null });

            const winnerName = socket.userData?.nickname || 'Người lạ';
            const winnerId = socket.userData?.userId || socket.id;
            const loserSocket = io.sockets.sockets.get(nextTurnId);

            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname, 'caro');
            }

            const pts = addScore(winnerId, winnerName, 35, true, 'caro');
            io.to(socket.room).emit('caro_ended', {
                reason: `🏆 ${winnerName} (${symbol}) đã xếp đủ 5 ô và chiến thắng Cờ Caro (+${pts} điểm)!`,
                gameType: 'caro',
                isChallengeMode: game.isChallengeMode
            });
            roomGames.delete(socket.room);
        } else {
            game.resetCaroTimer();
            io.to(socket.room).emit('caro_update', {
                index,
                symbol,
                turnId: nextTurnId,
                isChallengeMode: game.isChallengeMode,
                deadline: game.deadline
            });
        }
    });

    socket.on('submit_word', (rawWord) => {
        if (!socket.room || typeof rawWord !== 'string') return;
        const game = roomGames.get(socket.room);
        if (!game || game.type !== 'word_chain') return;
        if (game.turnId !== socket.id) return socket.emit('word_chain_error', 'Chưa tới lượt của bạn!');

        const cleanWord = rawWord.trim().toLowerCase().replace(/\s+/g, ' ');
        const playerName = socket.userData?.nickname || 'Người lạ';
        const parts = cleanWord.split(' ');

        const emitPublicMistake = (reason) => {
            io.to(socket.room).emit('word_chain_mistake', {
                playerName,
                word: cleanWord || '(trống)',
                reason,
                isChallengeMode: game.isChallengeMode
            });
        };

        if (parts.length !== 2 || parts[0].length < 1 || parts[1].length < 1) {
            return emitPublicMistake('Từ nối phải gồm đúng 2 tiếng!');
        }
        if (parts[0] === parts[1]) {
            return emitPublicMistake('Không được dùng 2 tiếng giống hệt nhau!');
        }

        const lastSyllable = game.currentWord.split(' ')[1];
        if (parts[0] !== lastSyllable) {
            return emitPublicMistake(`Phải bắt đầu bằng chữ "${lastSyllable.toUpperCase()}"!`);
        }
        if (game.usedWords.has(cleanWord)) {
            return emitPublicMistake(`Từ "${cleanWord}" đã được dùng rồi!`);
        }
        if (validDictionary.size > 0 && !validDictionary.has(cleanWord)) {
            return emitPublicMistake(`Từ "${cleanWord}" không có nghĩa trong từ điển!`);
        }

        game.usedWords.add(cleanWord);
        game.currentWord = cleanWord;

        const playerId = socket.userData?.userId || socket.id;
        const pts = addScore(playerId, playerName, 10, false, 'word_chain');

        const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
        const nextTurnId = clients.find(id => id !== socket.id);
        game.turnId = nextTurnId;
        game.resetTurnTimer();

        io.to(socket.room).emit('word_chain_update', {
            word: cleanWord,
            playerName,
            pts,
            turnId: nextTurnId,
            isChallengeMode: game.isChallengeMode,
            deadline: game.deadline
        });
    });

    socket.on('stop_minigame', () => {
        if (!socket.room) return;
        const game = roomGames.get(socket.room);
        if (!game) return;

        if (game.timer) clearTimeout(game.timer);
        const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
        const winnerId = clients.find(id => id !== socket.id);
        const winnerSocket = io.sockets.sockets.get(winnerId);

        const loserName = socket.userData?.nickname || 'Người lạ';
        const loserUserId = socket.userData?.userId || socket.id;
        const winnerName = winnerSocket?.userData?.nickname || 'Đối phương';
        const winnerUserId = winnerSocket?.userData?.userId || winnerId;

        recordLoss(loserUserId, loserName, game.type);
        const pts = addScore(winnerUserId, winnerName, 30, true, game.type);

        io.to(socket.room).emit('minigame_force_ended', {
            reason: `🏳️ ${loserName} đã đầu hàng! ${winnerName} thắng (+${pts} điểm)!`,
            gameType: game.type,
            isChallengeMode: game.isChallengeMode || false
        });
        roomGames.delete(socket.room);
    });

    // --- RỜI PHÒNG & NGẮT KẾT NỐI ---
    const handleLeaveRoomOnly = () => {
        waitingUsers = waitingUsers.filter(u => u.id !== socket.id);
        Object.keys(waitingArenaQueues).forEach(k => {
            waitingArenaQueues[k] = waitingArenaQueues[k].filter(u => u.id !== socket.id);
        });

        if (socket.room) {
            const game = roomGames.get(socket.room);
            if (game && game.timer) clearTimeout(game.timer);
            const wasChallenge = game?.isChallengeMode || socket.room.startsWith('arena_') || socket.room.startsWith('direct_word') || socket.room.startsWith('direct_caro') || socket.room.startsWith('direct_king');
            roomGames.delete(socket.room);
            roomLikes.delete(socket.room);

            const name = socket.userData?.nickname || 'Người lạ';
            socket.to(socket.room).emit('partner_disconnected', {
                message: `${name} đã rời phòng.`,
                isChallengeMode: wasChallenge
            });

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

    socket.on('leave_chat', handleLeaveRoomOnly);
    socket.on('disconnect', () => {
        handleLeaveRoomOnly();
        if (socket.myUserId) {
            const current = onlineUsers.get(socket.myUserId);
            if (current && current.socketId === socket.id) {
                onlineUsers.delete(socket.myUserId);
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server đang chạy tại: http://localhost:${PORT}`);
});