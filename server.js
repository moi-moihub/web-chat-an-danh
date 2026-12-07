const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

let waitingUsers = [];
const waitingArenaQueues = {
    word_chain: [],
    caro: [],
    king_vn: []
};

const roomGames = new Map();
const roomLikes = new Map();
const leaderboard = new Map(); // userId -> { userId, name, score, wins, played, streak, games }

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
    'hạnh phúc', 'giấc mơ', 'thời gian', 'kỷ niệm', 'biển xanh'
];

const kingVietnameseWords = [
    'thanh xuân', 'trà sữa', 'bánh tráng trộn', 'cà phê sữa', 'học sinh',
    'phi hành gia', 'đồng hồ cát', 'bầu trời đêm', 'mùa hè xanh', 'tình bạn',
    'ngôi sao băng', 'giấc mơ trưa', 'kỷ niệm xưa', 'thành phố', 'ánh dương'
];

function isNightOwlHour() {
    const hour = new Date().getHours();
    return hour >= 21 || hour < 1;
}

function getMultiplier() {
    return isNightOwlHour() ? 2 : 1;
}

function addScore(userId, nickname, basePoints, isWin = false, gameType = 'word_chain', isLoss = false) {
    if (!userId) return 0;
    const cleanName = (nickname || '').trim().slice(0, 25) || 'Người chơi ẩn danh';
    const earned = basePoints * getMultiplier();

    const current = leaderboard.get(userId) || {
        userId,
        name: cleanName,
        score: 0,
        wins: 0,
        played: 0,
        streak: 0,
        games: { word_chain: 0, caro: 0, king_vn: 0 }
    };

    current.name = cleanName;
    current.score += earned;
    if (current.games[gameType] !== undefined) {
        current.games[gameType] += earned;
    }

    if (isWin) {
        current.wins += 1;
        current.played += 1;
        current.streak += 1;
    } else if (isLoss) {
        current.played += 1;
        current.streak = 0;
    }

    leaderboard.set(userId, current);
    return earned;
}

function recordLoss(userId, nickname) {
    if (!userId) return;
    const cleanName = (nickname || '').trim().slice(0, 25) || 'Người chơi ẩn danh';
    const current = leaderboard.get(userId) || {
        userId,
        name: cleanName,
        score: 0,
        wins: 0,
        played: 0,
        streak: 0,
        games: { word_chain: 0, caro: 0, king_vn: 0 }
    };
    current.name = cleanName;
    current.played += 1;
    current.streak = 0;
    leaderboard.set(userId, current);
}

function getLeaderboardPayload(requestUserId = null) {
    const allUsers = Array.from(leaderboard.values());

    const overall = [...allUsers]
        .sort((a, b) => b.score - a.score || b.wins - a.wins)
        .slice(0, 10)
        .map(u => ({ ...u, displayScore: u.score }));

    const byGame = (type) => [...allUsers]
        .filter(u => (u.games?.[type] || 0) > 0)
        .sort((a, b) => (b.games[type] || 0) - (a.games[type] || 0))
        .slice(0, 10)
        .map(u => ({ ...u, displayScore: u.games[type] }));

    let myRank = null;
    if (requestUserId) {
        const sortedAll = [...allUsers].sort((a, b) => b.score - a.score || b.wins - a.wins);
        const idx = sortedAll.findIndex(u => u.userId === requestUserId);
        if (idx !== -1) {
            myRank = { rank: idx + 1, ...sortedAll[idx] };
        }
    }

    return {
        overall,
        word_chain: byGame('word_chain'),
        caro: byGame('caro'),
        king_vn: byGame('king_vn'),
        myRank
    };
}

function getUserBadge(userId) {
    if (!userId) return '🌱 Tân Binh Chill';
    const allSorted = Array.from(leaderboard.values()).sort((a, b) => b.score - a.score || b.wins - a.wins);
    const rankIndex = allSorted.findIndex(u => u.userId === userId);
    const stats = leaderboard.get(userId);

    if (rankIndex === 0 && stats && stats.score > 0) return '👑 Top 1 Vua Trò Chơi';
    if (rankIndex > 0 && rankIndex < 3 && stats && stats.score > 0) return '🥈 Top 3 Cao Thủ';
    if (stats && stats.streak >= 3) return `🔥 Chuỗi thắng ${stats.streak}`;
    if (stats && stats.score >= 50) return '⭐ Chiến Thần Mini-game';
    if (stats && stats.score > 0) return `⚡ Tân Binh (${stats.score}đ)`;
    return '🌱 Tân Binh Chill';
}

setInterval(() => {
    io.emit('online_count', io.engine.clientsCount);
}, 5000);

// ================= KHỞI TẠO CÁC MINI-GAME =================
function initWordChainGame(room, firstTurnId, starterName, isChallengeMode = false) {
    const firstWord = starterWords[Math.floor(Math.random() * starterWords.length)];
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const gameState = {
        type: 'word_chain',
        currentWord: firstWord,
        usedWords: new Set([firstWord]),
        turnId: firstTurnId,
        isChallengeMode,
        timer: null
    };

    const resetTurnTimer = () => {
        if (gameState.timer) clearTimeout(gameState.timer);
        gameState.timer = setTimeout(() => {
            const loserSocket = io.sockets.sockets.get(gameState.turnId);
            const winnerId = clients.find(id => id !== gameState.turnId);
            const winnerSocket = io.sockets.sockets.get(winnerId);

            const winnerName = winnerSocket?.userData?.nickname || 'Đối phương';
            const loserName = loserSocket?.userData?.nickname || 'Người chơi';

            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserName);
            }
            const pts = winnerSocket?.userData?.userId
                ? addScore(winnerSocket.userData.userId, winnerName, 30, true, 'word_chain', false)
                : 30;

            io.to(room).emit('word_chain_ended', {
                reason: `⏰ Hết 15 giây! ${loserName} thua cuộc. ${winnerName} thắng (+${pts} điểm)!`,
                leaderboard: getLeaderboardPayload(),
                isChallengeMode
            });
            roomGames.delete(room);
        }, 15000);
    };

    gameState.resetTurnTimer = resetTurnTimer;
    roomGames.set(room, gameState);

    io.to(room).emit('word_chain_started', {
        word: firstWord,
        turnId: firstTurnId,
        starterName,
        isChallengeMode
    });
    resetTurnTimer();
}

function initCaroGame(room, firstTurnId, starterName, isChallengeMode = false) {
    const size = 12;
    const board = Array(size * size).fill(null);
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const symbols = {};
    symbols[firstTurnId] = 'X';
    const secondId = clients.find(id => id !== firstTurnId);
    symbols[secondId] = 'O';

    roomGames.set(room, {
        type: 'caro',
        size,
        board,
        turnId: firstTurnId,
        symbols,
        isChallengeMode
    });

    io.to(room).emit('caro_started', {
        size,
        turnId: firstTurnId,
        symbols,
        starterName,
        isChallengeMode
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

    roomGames.set(room, {
        type: 'king_vn',
        answer,
        isChallengeMode
    });

    io.to(room).emit('king_vn_started', {
        scrambled,
        starterName,
        isChallengeMode
    });
}

// ================= SOCKET.IO HANDLERS =================
io.on('connection', (socket) => {
    socket.lastMsgTime = 0;
    socket.emit('online_count', io.engine.clientsCount);
    socket.emit('leaderboard_data', getLeaderboardPayload());
    socket.emit('community_init', { topic: weeklyTopic, messages: communityMessages });

    socket.on('get_leaderboard', (userId) => {
        socket.emit('leaderboard_data', getLeaderboardPayload(userId || socket.userData?.userId));
    });

    socket.on('check_my_badge', (data) => {
        const userId = typeof data === 'object' ? data.userId : null;
        const nickname = typeof data === 'object' ? data.nickname : data;
        if (userId && leaderboard.has(userId) && nickname) {
            const entry = leaderboard.get(userId);
            entry.name = nickname.trim().slice(0, 25) || entry.name;
            leaderboard.set(userId, entry);
        }
        socket.emit('my_badge_data', getUserBadge(userId));
    });

    // --- CHAT CỘNG ĐỒNG ---
    socket.on('send_community_msg', (data) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 500) return;
        socket.lastMsgTime = now;

        const text = (data?.text || '').trim().slice(0, 400);
        if (!text) return;

        const nickname = (data?.nickname || '').trim().slice(0, 25) || 'Ẩn danh';
        const userId = data?.userId || socket.id;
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

        const userId = profile?.userId || socket.id;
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

    // --- THẺ PHÁ BĂNG & THẢ TIM ---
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
                io.to(socket.room).emit('heart_status', { liked: true, mutual: true });
                io.to(socket.room).emit('system_notice', '💖 Cả hai đã cùng thả tim! Tính năng gửi link / thông tin liên lạc đã được mở khóa.');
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
                const winnerName = socket.userData?.nickname || 'Người lạ';
                const winnerId = socket.userData?.userId || socket.id;
                const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
                const loserSocket = io.sockets.sockets.get(clients.find(id => id !== socket.id));

                if (loserSocket?.userData?.userId) {
                    recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname);
                }
                const pts = addScore(winnerId, winnerName, 25, true, 'king_vn', false);

                io.to(socket.room).emit('king_vn_ended', {
                    reason: `🎉 Chính xác! Đáp án là "${activeGame.answer.toUpperCase()}". ${winnerName} giành chiến thắng (+${pts} điểm)!`,
                    leaderboard: getLeaderboardPayload(),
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
            return socket.emit('system_notice', '🔒 Tính năng gửi link/info đang khóa. Hãy bấm nút "💖 Giữ liên lạc" ở góc trên — nếu cả 2 cùng bấm sẽ tự động mở khóa!');
        }

        socket.to(socket.room).emit('receive_message', cleanMsg);
    });

    socket.on('typing', (isTyping) => {
        if (socket.room) socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
    });

    // --- ĐẤU TRƯỜNG VUA TRÒ CHƠI ---
    socket.on('find_arena_match', (data) => {
        const gameType = data?.gameType || 'word_chain';
        if (!waitingArenaQueues[gameType]) return;
        if (socket.room || waitingArenaQueues[gameType].some(u => u.id === socket.id)) return;

        const userId = data?.userId || socket.id;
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

    socket.on('submit_arena_kingvn', (rawGuess) => {
        if (!socket.room || typeof rawGuess !== 'string') return;
        const game = roomGames.get(socket.room);
        if (!game || game.type !== 'king_vn') return;

        const cleanGuess = rawGuess.trim().toLowerCase().replace(/\s+/g, ' ');
        const playerName = socket.userData?.nickname || 'Người chơi';
        const playerId = socket.userData?.userId || socket.id;

        if (cleanGuess === game.answer) {
            const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
            const loserSocket = io.sockets.sockets.get(clients.find(id => id !== socket.id));
            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname);
            }

            const pts = addScore(playerId, playerName, 25, true, 'king_vn', false);
            io.to(socket.room).emit('king_vn_ended', {
                reason: `🎉 Chính xác! Đáp án là "${game.answer.toUpperCase()}". ${playerName} chiến thắng (+${pts} điểm)!`,
                leaderboard: getLeaderboardPayload(),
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

        io.to(socket.room).emit('caro_update', {
            index,
            symbol,
            turnId: nextTurnId,
            isChallengeMode: game.isChallengeMode
        });

        if (checkCaroWin(game.board, game.size, index, symbol)) {
            const winnerName = socket.userData?.nickname || 'Người lạ';
            const winnerId = socket.userData?.userId || socket.id;
            const loserSocket = io.sockets.sockets.get(nextTurnId);

            if (loserSocket?.userData?.userId) {
                recordLoss(loserSocket.userData.userId, loserSocket.userData.nickname);
            }

            const pts = addScore(winnerId, winnerName, 35, true, 'caro', false);
            io.to(socket.room).emit('caro_ended', {
                reason: `🏆 ${winnerName} (${symbol}) đã xếp đủ 5 ô và chiến thắng Cờ Caro (+${pts} điểm)!`,
                leaderboard: getLeaderboardPayload(),
                isChallengeMode: game.isChallengeMode
            });
            roomGames.delete(socket.room);
        }
    });

    socket.on('submit_word', (rawWord) => {
        if (!socket.room || typeof rawWord !== 'string') return;
        const game = roomGames.get(socket.room);
        if (!game || game.type !== 'word_chain') return;
        if (game.turnId !== socket.id) return socket.emit('word_chain_error', 'Chưa tới lượt của bạn!');

        const cleanWord = rawWord.trim().toLowerCase().replace(/\s+/g, ' ');
        const parts = cleanWord.split(' ');

        if (parts.length !== 2 || parts[0].length < 1 || parts[1].length < 1) {
            return socket.emit('word_chain_error', 'Từ nối phải gồm đúng 2 tiếng (VD: "học sinh")!');
        }
        if (parts[0] === parts[1]) {
            return socket.emit('word_chain_error', 'Không được dùng 2 tiếng giống hệt nhau!');
        }

        const lastSyllable = game.currentWord.split(' ')[1];
        if (parts[0] !== lastSyllable) {
            return socket.emit('word_chain_error', `Phải bắt đầu bằng chữ "${lastSyllable.toUpperCase()}"!`);
        }
        if (game.usedWords.has(cleanWord)) {
            return socket.emit('word_chain_error', `Từ "${cleanWord}" đã được dùng rồi!`);
        }

        game.usedWords.add(cleanWord);
        game.currentWord = cleanWord;

        const playerName = socket.userData?.nickname || 'Người lạ';
        const playerId = socket.userData?.userId || socket.id;
        const pts = addScore(playerId, playerName, 10, false, 'word_chain', false);

        const clients = Array.from(io.sockets.adapter.rooms.get(socket.room) || []);
        const nextTurnId = clients.find(id => id !== socket.id);
        game.turnId = nextTurnId;

        io.to(socket.room).emit('word_chain_update', {
            word: cleanWord,
            playerName,
            pts,
            turnId: nextTurnId,
            isChallengeMode: game.isChallengeMode
        });

        game.resetTurnTimer();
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

        recordLoss(loserUserId, loserName);
        const pts = addScore(winnerUserId, winnerName, 30, true, game.type, false);

        io.to(socket.room).emit('minigame_force_ended', {
            reason: `🏳️ ${loserName} đã đầu hàng! ${winnerName} thắng (+${pts} điểm)!`,
            leaderboard: getLeaderboardPayload(),
            isChallengeMode: game.isChallengeMode || false
        });
        roomGames.delete(socket.room);
    });

    // --- RỜI PHÒNG ---
    const handleLeave = () => {
        waitingUsers = waitingUsers.filter(u => u.id !== socket.id);
        Object.keys(waitingArenaQueues).forEach(k => {
            waitingArenaQueues[k] = waitingArenaQueues[k].filter(u => u.id !== socket.id);
        });

        if (socket.room) {
            const game = roomGames.get(socket.room);
            if (game && game.timer) clearTimeout(game.timer);
            const wasChallenge = game?.isChallengeMode || socket.room.startsWith('arena_');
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

    socket.on('leave_chat', handleLeave);
    socket.on('disconnect', handleLeave);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server đang chạy tại: http://localhost:${PORT}`);
});