const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

// ================= 1. KẾT NỐI MONGODB ATLAS =================
const MONGO_URI = process.env.MONGO_URI || '';
const userStats = new Map();   // userId -> { userId, name, streak, history: [] }
const userFriends = new Map(); // userId -> Set(friendUserId)

const UserSchema = new mongoose.Schema({
    userId: { type: String, unique: true, required: true },
    name: String,
    nickname: String,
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

const BottleSchema = new mongoose.Schema({
    senderUserId: { type: String, required: true },
    senderName: String,
    senderBadge: String,
    tag: String,
    content: { type: String, required: true },
    createdAt: { type: Number, default: Date.now }
});

const BottleModel = mongoose.model('Bottle', BottleSchema);
let memoryBottles = [];

async function loadDataFromMongo() {
    try {
        const allDocs = await UserModel.find({});
        for (const doc of allDocs) {
            userStats.set(doc.userId, {
                userId: doc.userId,
                name: doc.name || doc.nickname || 'Người chơi ẩn danh',
                streak: doc.streak || 0,
                history: Array.isArray(doc.history) ? doc.history : []
            });
            if (doc.friends && doc.friends.length > 0) {
                userFriends.set(doc.userId, new Set(doc.friends));
            }
        }
        console.log(`📦 Đã khôi phục ${allDocs.length} hồ sơ người chơi từ MongoDB.`);
    } catch (err) {
        console.error('❌ Lỗi tải dữ liệu từ MongoDB:', err.message);
    }
}

async function saveUserToMongo(userId) {
    if (!MONGO_URI || mongoose.connection.readyState !== 1 || !userId || userId === 'BOT_AI_PLAYER') return;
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
                history: stat.history.slice(-300)
            },
            { upsert: true, new: true }
        );
    } catch (err) {
        console.error('❌ Lỗi lưu user xuống MongoDB:', err.message);
    }
}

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

// ================= 2. NẠP TỪ ĐIỂN TIẾNG VIỆT =================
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
        console.log(`📚 Đã nạp ${validDictionary.size} từ tiếng Việt hợp lệ vào từ điển.`);
    }
} catch (err) {
    console.error('❌ Lỗi đọc file từ điển:', err);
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
    const hour = new Date(Date.now() + 7 * 3600 * 1000).getUTCHours();
    return hour >= 21 || hour < 1;
}

function getMultiplier() {
    return isNightOwlHour() ? 2 : 1;
}

function ensureUserRecord(userId, nickname) {
    if (!userId || userId === 'BOT_AI_PLAYER') return null;
    const cleanName = (nickname || '').trim().slice(0, 25) || 'Người chơi ẩn danh';
    if (!userStats.has(userId)) {
        userStats.set(userId, { userId, name: cleanName, streak: 0, history: [] });
    } else if (nickname) {
        userStats.get(userId).name = cleanName;
    }
    return userStats.get(userId);
}

function getUserTotalScore(userId) {
    if (!userId || !userStats.has(userId)) return 0;
    const user = userStats.get(userId);
    let total = 0;
    for (const ev of user.history) {
        total = Math.max(0, total + (ev.points || 0));
    }
    return total;
}

function addScore(userId, nickname, basePoints, isWin = false, gameType = 'word_chain') {
    if (!userId || userId === 'BOT_AI_PLAYER') return 0;
    const record = ensureUserRecord(userId, nickname);
    const earned = basePoints * getMultiplier();
    record.history.push({ points: earned, isWin, isLoss: false, gameType, ts: Date.now() });
    if (isWin) record.streak += 1;
    saveUserToMongo(userId);
    return earned;
}

function applyEclipseDelta(userId, nickname, deltaPoints, isWin) {
    if (!userId || userId === 'BOT_AI_PLAYER') return 0;
    const record = ensureUserRecord(userId, nickname);
    const currentScore = getUserTotalScore(userId);
    const nextScore = Math.max(0, currentScore + deltaPoints);
    const actualDelta = nextScore - currentScore;

    record.history.push({
        points: actualDelta,
        isWin: Boolean(isWin),
        isLoss: !isWin,
        gameType: 'eclipse',
        ts: Date.now()
    });
    if (isWin) record.streak += 1;
    else record.streak = 0;

    saveUserToMongo(userId);
    return actualDelta;
}

function recordLoss(userId, nickname, gameType = 'word_chain') {
    if (!userId || userId === 'BOT_AI_PLAYER') return;
    const record = ensureUserRecord(userId, nickname);
    record.history.push({ points: 0, isWin: false, isLoss: true, gameType, ts: Date.now() });
    record.streak = 0;
    saveUserToMongo(userId);
}

function getTimeThreshold(timeframe) {
    const vnOffset = 7 * 3600 * 1000;
    const nowVn = new Date(Date.now() + vnOffset);
    const y = nowVn.getUTCFullYear();
    const m = nowVn.getUTCMonth();
    const d = nowVn.getUTCDate();

    if (timeframe === 'today') return Date.UTC(y, m, d) - vnOffset;
    if (timeframe === 'week') {
        const day = nowVn.getUTCDay();
        const diff = d - day + (day === 0 ? -6 : 1);
        return Date.UTC(y, m, diff) - vnOffset;
    }
    if (timeframe === 'month') return Date.UTC(y, m, 1) - vnOffset;
    return 0;
}

function buildRankingsForTimeframe(timeframe, requestUserId = null) {
    const minTs = getTimeThreshold(timeframe);
    const computed = [];

    for (const user of userStats.values()) {
        const filteredEvents = user.history.filter(e => e.ts >= minTs);
        if (filteredEvents.length === 0 && timeframe !== 'all') continue;

        let score = 0, wins = 0, played = 0;
        const games = { word_chain: 0, caro: 0, king_vn: 0, eclipse: 0 };

        for (const ev of filteredEvents) {
            const pts = ev.points || 0;
            score = Math.max(0, score + pts);
            if (games[ev.gameType] !== undefined) {
                games[ev.gameType] = Math.max(0, games[ev.gameType] + pts);
            }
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

    return {
        timeframe,
        overall,
        word_chain: byGame('word_chain'),
        caro: byGame('caro'),
        king_vn: byGame('king_vn'),
        eclipse: byGame('eclipse'),
        myRank
    };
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

// ================= BỘ MÔN NHẬT THỰC (CHIP CỘNG DỒN & KÉO NẶN MÁI VÒM) =================
function rollSunMoonCoins() {
    const coins = Array.from({ length: 4 }, () => Math.random() < 0.5);
    const sunCount = coins.filter(Boolean).length;
    const outcome = (sunCount % 2 === 0) ? 'sun' : 'moon';
    return {
        coins: coins.map(isSun => (isSun ? '☀️' : '🌙')),
        sunCount,
        moonCount: 4 - sunCount,
        outcome
    };
}

function computeEclipsePools(betsMap) {
    let sunTotal = 0;
    let moonTotal = 0;
    for (const entry of betsMap.values()) {
        sunTotal += entry.sun || 0;
        moonTotal += entry.moon || 0;
    }
    return { sunTotal, moonTotal };
}

function settleEclipseBets(betsMap, result) {
    const roundLogs = [];
    for (const [sid, entry] of betsMap.entries()) {
        const s = io.sockets.sockets.get(sid);
        let netDelta = 0;
        let hasWin = false;
        const details = [];

        if (entry.sun > 0 || entry.freeSun) {
            if (result.outcome === 'sun') {
                const winAmt = entry.sun > 0 ? entry.sun : 5;
                netDelta += winAmt;
                hasWin = true;
                details.push(`☀️+${winAmt}đ`);
            } else if (entry.sun > 0) {
                netDelta -= entry.sun;
                details.push(`☀️-${entry.sun}đ`);
            }
        }

        if (entry.moon > 0 || entry.freeMoon) {
            if (result.outcome === 'moon') {
                const winAmt = entry.moon > 0 ? entry.moon : 5;
                netDelta += winAmt;
                hasWin = true;
                details.push(`🌙+${winAmt}đ`);
            } else if (entry.moon > 0) {
                netDelta -= entry.moon;
                details.push(`🌙-${entry.moon}đ`);
            }
        }

        if (details.length > 0) {
            applyEclipseDelta(entry.userId, entry.nickname, netDelta, hasWin);
            const sign = netDelta >= 0 ? `+${netDelta}` : `${netDelta}`;
            roundLogs.push(`${netDelta >= 0 ? '🎉' : '💫'} ${entry.nickname} (${details.join(', ')}) ➔ Tổng ${sign}đ`);
        }

        if (s) {
            s.emit('ec_my_score_update', getUserTotalScore(entry.userId));
        }
    }
    return roundLogs;
}

// --- CHẾ ĐỘ 1: ĐÀI QUAN SÁT CỘNG ĐỒNG 24/7 ---
const GLOBAL_ECLIPSE_ROOM = 'eclipse_community_247';
const globalEclipse = {
    phase: 'betting', // 'betting' (12s) | 'revealing' (5s kéo mở Mái Vòm)
    deadline: Date.now() + 12000,
    // socketId -> { userId, nickname, sun, moon, freeSun, freeMoon }
    bets: new Map(),
    history: ['☀️', '🌙', '☀️', '☀️', '🌙', '🌙', '☀️', '🌙']
};

function startGlobalEclipseLoop() {
    globalEclipse.phase = 'betting';
    globalEclipse.deadline = Date.now() + 12000;
    globalEclipse.bets.clear();

    io.to(GLOBAL_ECLIPSE_ROOM).emit('ec_community_state', {
        phase: 'betting',
        deadline: globalEclipse.deadline,
        history: globalEclipse.history
    });

    setTimeout(() => {
        globalEclipse.phase = 'revealing';
        const revealDuration = 5000; // 5 giây để người chơi kéo mở Mái Vòm
        globalEclipse.deadline = Date.now() + revealDuration;

        const result = rollSunMoonCoins();
        globalEclipse.history.push(result.outcome === 'sun' ? '☀️' : '🌙');
        if (globalEclipse.history.length > 14) globalEclipse.history.shift();

        const roundLogs = settleEclipseBets(globalEclipse.bets, result);

        io.to(GLOBAL_ECLIPSE_ROOM).emit('ec_community_result', {
            ...result,
            outcomeLabel: result.outcome === 'sun' ? '☀️ THÁI DƯƠNG' : '🌙 NGUYỆT ẢNH',
            history: globalEclipse.history,
            logs: roundLogs,
            revealDuration
        });

        setTimeout(startGlobalEclipseLoop, revealDuration);
    }, 12000);
}
startGlobalEclipseLoop();

// --- CHẾ ĐỘ 2: MỞ PHÒNG RIÊNG NHẬT THỰC ---
const privateEclipseRooms = new Map();

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return privateEclipseRooms.has(code) ? generateRoomCode() : code;
}

// ================= 3. TRÍ TUỆ NHÂN TẠO BOT AI =================
const BOT_ID = 'BOT_AI_PLAYER';
const botNames = ['Mèo Mướp 2k7', 'Capybara Hệ Chiến', 'Trà Sữa Full Topping', 'Cú Đêm Thức Khuya', 'Gấu Trúc Lười', 'Cáo Nhỏ Lowkey'];
const botChatReplies = [
    'Đánh căng quá nha bạn ơi 😅',
    'Từ này hơi khó đấy, đợi mình nghĩ xíu...',
    'Nước đi hay đấy!',
    'Hôm nay mạng mượt ghê, làm thêm ván nữa không?',
    'Suýt thì mình thua nước vừa rồi!'
];

function getRandomBotProfile() {
    const name = botNames[Math.floor(Math.random() * botNames.length)];
    return { userId: BOT_ID, nickname: name, badge: '⭐ Chiến Thần Mini-game' };
}

function getBotNextWord(lastSyllable, usedWords) {
    const pool = dictionaryArray.length > 0 ? dictionaryArray : starterWords;
    const candidates = pool.filter(w => {
        const parts = w.split(' ');
        return parts.length === 2 && parts[0] === lastSyllable && !usedWords.has(w);
    });
    if (candidates.length === 0) return null;
    return candidates[Math.floor(Math.random() * candidates.length)];
}

function getBotCaroMove(board, size, botSymbol, playerSymbol) {
    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    let bestScore = -1;
    let bestMoves = [];

    const countLine = (r, c, dr, dc, sym) => {
        let count = 0;
        for (let step = 1; step <= 4; step++) {
            const nr = r + dr * step, nc = c + dc * step;
            if (nr < 0 || nr >= size || nc < 0 || nc >= size || board[nr * size + nc] !== sym) break;
            count++;
        }
        return count;
    };

    for (let i = 0; i < board.length; i++) {
        if (board[i] !== null) continue;
        const r = Math.floor(i / size);
        const c = i % size;
        let score = 0;

        for (const [dr, dc] of dirs) {
            const atk = countLine(r, c, dr, dc, botSymbol) + countLine(r, c, -dr, -dc, botSymbol);
            const def = countLine(r, c, dr, dc, playerSymbol) + countLine(r, c, -dr, -dc, playerSymbol);

            if (atk >= 4) score += 10000;
            else if (def >= 4) score += 8000;
            else if (atk === 3) score += 1000;
            else if (def === 3) score += 900;
            else if (atk === 2) score += 150;
            else if (def === 2) score += 120;
            else if (atk === 1 || def === 1) score += 20;
        }

        if (score > bestScore) {
            bestScore = score;
            bestMoves = [i];
        } else if (score === bestScore) {
            bestMoves.push(i);
        }
    }

    if (bestScore === 0) {
        const center = Math.floor((size * size) / 2) + Math.floor(size / 2);
        if (board[center] === null) return center;
    }
    return bestMoves[Math.floor(Math.random() * bestMoves.length)];
}

// ================= 4. KHỞI TẠO CÁC MINI-GAME NGƯỜI THẬT =================
function initWordChainGame(room, firstTurnId, starterName, isChallengeMode = false) {
    const firstWord = getRandomStarterWord();
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const WORD_TURN_TIME = 15000;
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
    const size = 30;
    const board = Array(size * size).fill(null);
    const clients = Array.from(io.sockets.adapter.rooms.get(room) || []);
    if (clients.length < 2) return;

    const symbols = {};
    symbols[firstTurnId] = 'X';
    const secondId = clients.find(id => id !== firstTurnId);
    symbols[secondId] = 'O';

    const CARO_TURN_TIME = 20000;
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

    const KING_VN_TIME = 60000;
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

// ================= 5. PHIÊN CHƠI VỚI BOT AI =================
function startBotGameSession(room, playerSocket, bot, gameType) {
    if (gameType === 'word_chain') {
        const firstWord = getRandomStarterWord();
        const usedWords = new Set([firstWord]);
        let currentWord = firstWord;
        let turnId = playerSocket.id;

        const gameState = { type: 'word_chain', isBot: true, isChallengeMode: true, timer: null };

        const triggerBotTurn = () => {
            const delay = 2000 + Math.floor(Math.random() * 2000);
            gameState.timer = setTimeout(() => {
                if (!roomGames.has(room)) return;
                const lastSyllable = currentWord.split(' ')[1];
                const botWord = getBotNextWord(lastSyllable, usedWords);

                if (!botWord) {
                    const pts = addScore(playerSocket.userData.userId, playerSocket.userData.nickname, 30, true, 'word_chain');
                    playerSocket.emit('word_chain_ended', {
                        reason: `🎉 ${bot.nickname} chịu thua vì hết từ nối! Bạn thắng (+${pts} điểm)!`,
                        isChallengeMode: true
                    });
                    roomGames.delete(room);
                    return;
                }

                usedWords.add(botWord);
                currentWord = botWord;
                turnId = playerSocket.id;
                const deadline = Date.now() + 15000;

                playerSocket.emit('word_chain_update', {
                    word: botWord,
                    playerName: bot.nickname,
                    pts: 0,
                    turnId: playerSocket.id,
                    isChallengeMode: true,
                    deadline
                });
                startPlayerTimer();
            }, delay);
        };

        const startPlayerTimer = () => {
            if (gameState.timer) clearTimeout(gameState.timer);
            gameState.timer = setTimeout(() => {
                if (!roomGames.has(room)) return;
                recordLoss(playerSocket.userData.userId, playerSocket.userData.nickname, 'word_chain');
                playerSocket.emit('word_chain_ended', {
                    reason: `⏰ Hết 15 giây! Bạn thua cuộc. ${bot.nickname} giành chiến thắng!`,
                    isChallengeMode: true
                });
                roomGames.delete(room);
            }, 15000);
        };

        gameState.handlePlayerWord = (rawWord) => {
            if (turnId !== playerSocket.id) return;
            const cleanWord = rawWord.trim().toLowerCase().replace(/\s+/g, ' ');
            const parts = cleanWord.split(' ');
            const lastSyllable = currentWord.split(' ')[1];

            const fail = (msg) => playerSocket.emit('word_chain_mistake', {
                playerName: playerSocket.userData.nickname,
                word: cleanWord || '(trống)',
                reason: msg,
                isChallengeMode: true
            });

            if (parts.length !== 2) return fail('Từ nối phải gồm đúng 2 tiếng!');
            if (parts[0] === parts[1]) return fail('Không dùng 2 tiếng giống nhau!');
            if (parts[0] !== lastSyllable) return fail(`Phải bắt đầu bằng chữ "${lastSyllable.toUpperCase()}"!`);
            if (usedWords.has(cleanWord)) return fail(`Từ "${cleanWord}" đã dùng rồi!`);
            if (validDictionary.size > 0 && !validDictionary.has(cleanWord)) return fail(`Từ "${cleanWord}" không có trong từ điển!`);

            if (gameState.timer) clearTimeout(gameState.timer);
            usedWords.add(cleanWord);
            currentWord = cleanWord;
            turnId = BOT_ID;

            const pts = addScore(playerSocket.userData.userId, playerSocket.userData.nickname, 10, false, 'word_chain');
            playerSocket.emit('word_chain_update', {
                word: cleanWord,
                playerName: playerSocket.userData.nickname,
                pts,
                turnId: BOT_ID,
                isChallengeMode: true,
                deadline: Date.now() + 15000
            });
            triggerBotTurn();
        };

        roomGames.set(room, gameState);
        playerSocket.emit('word_chain_started', {
            word: firstWord,
            turnId: playerSocket.id,
            starterName: 'Hệ thống',
            isChallengeMode: true,
            deadline: Date.now() + 15000
        });
        startPlayerTimer();

    } else if (gameType === 'caro') {
        const size = 30;
        const board = Array(size * size).fill(null);
        const symbols = { [playerSocket.id]: 'X', [BOT_ID]: 'O' };
        let turnId = playerSocket.id;

        const gameState = { type: 'caro', isBot: true, isChallengeMode: true, timer: null };

        const startPlayerCaroTimer = () => {
            if (gameState.timer) clearTimeout(gameState.timer);
            gameState.timer = setTimeout(() => {
                if (!roomGames.has(room)) return;
                recordLoss(playerSocket.userData.userId, playerSocket.userData.nickname, 'caro');
                playerSocket.emit('caro_ended', {
                    reason: `⏰ Hết 20 giây! ${bot.nickname} thắng Cờ Caro!`,
                    isChallengeMode: true
                });
                roomGames.delete(room);
            }, 20000);
        };

        gameState.handlePlayerCaro = (index) => {
            if (turnId !== playerSocket.id || board[index] !== null) return;
            if (gameState.timer) clearTimeout(gameState.timer);

            board[index] = 'X';
            if (checkCaroWin(board, size, index, 'X')) {
                playerSocket.emit('caro_update', { index, symbol: 'X', turnId: BOT_ID, isChallengeMode: true, deadline: null });
                const pts = addScore(playerSocket.userData.userId, playerSocket.userData.nickname, 35, true, 'caro');
                playerSocket.emit('caro_ended', {
                    reason: `🏆 Bạn (X) đã chiến thắng ${bot.nickname} (+${pts} điểm)!`,
                    isChallengeMode: true
                });
                roomGames.delete(room);
                return;
            }

            turnId = BOT_ID;
            playerSocket.emit('caro_update', { index, symbol: 'X', turnId: BOT_ID, isChallengeMode: true, deadline: Date.now() + 20000 });

            gameState.timer = setTimeout(() => {
                if (!roomGames.has(room)) return;
                const botIdx = getBotCaroMove(board, size, 'O', 'X');
                board[botIdx] = 'O';

                if (checkCaroWin(board, size, botIdx, 'O')) {
                    playerSocket.emit('caro_update', { index: botIdx, symbol: 'O', turnId: playerSocket.id, isChallengeMode: true, deadline: null });
                    recordLoss(playerSocket.userData.userId, playerSocket.userData.nickname, 'caro');
                    playerSocket.emit('caro_ended', {
                        reason: `🤖 ${bot.nickname} (O) đã xếp đủ 5 ô và chiến thắng!`,
                        isChallengeMode: true
                    });
                    roomGames.delete(room);
                } else {
                    turnId = playerSocket.id;
                    playerSocket.emit('caro_update', { index: botIdx, symbol: 'O', turnId: playerSocket.id, isChallengeMode: true, deadline: Date.now() + 20000 });
                    startPlayerCaroTimer();
                }
            }, 1200 + Math.floor(Math.random() * 1300));
        };

        roomGames.set(room, gameState);
        playerSocket.emit('caro_started', {
            size,
            turnId: playerSocket.id,
            symbols,
            starterName: 'Hệ thống',
            isChallengeMode: true,
            deadline: Date.now() + 20000
        });
        startPlayerCaroTimer();

    } else if (gameType === 'king_vn') {
        const answer = kingVietnameseWords[Math.floor(Math.random() * kingVietnameseWords.length)];
        const chars = answer.replace(/\s+/g, '').split('');
        for (let i = chars.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [chars[i], chars[j]] = [chars[j], chars[i]];
        }
        const scrambled = chars.join(' / ');
        const botSolveDelay = 14000 + Math.floor(Math.random() * 10000);

        const timer = setTimeout(() => {
            if (!roomGames.has(room)) return;
            recordLoss(playerSocket.userData.userId, playerSocket.userData.nickname, 'king_vn');
            playerSocket.emit('king_vn_ended', {
                reason: `⚡ ${bot.nickname} đã giải nhanh hơn! Đáp án là "${answer.toUpperCase()}"!`,
                isChallengeMode: true
            });
            roomGames.delete(room);
        }, botSolveDelay);

        roomGames.set(room, { type: 'king_vn', isBot: true, answer, isChallengeMode: true, timer });
        playerSocket.emit('king_vn_started', {
            scrambled,
            starterName: 'Hệ thống',
            isChallengeMode: true,
            deadline: Date.now() + 60000
        });
    }
}

// ================= 6. SOCKET.IO HANDLERS =================
io.on('connection', (socket) => {
    socket.lastMsgTime = 0;
    socket.ecRoom = null;
    socket.ecPrivateCode = null;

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

    // ================= SỰ KIỆN ĐÀI QUAN SÁT NHẬT THỰC (CHIP NHIỀU LẦN & MÁI VÒM) =================
    socket.on('join_ec_community', () => {
        if (socket.ecRoom) socket.leave(socket.ecRoom);
        socket.join(GLOBAL_ECLIPSE_ROOM);
        socket.ecRoom = GLOBAL_ECLIPSE_ROOM;
        socket.ecPrivateCode = null;

        const existing = globalEclipse.bets.get(socket.id) || { sun: 0, moon: 0 };
        socket.emit('ec_joined', {
            mode: 'community',
            roomCode: 'ĐÀI CỘNG ĐỒNG 24/7',
            isHost: false,
            myScore: getUserTotalScore(socket.myUserId),
            myBets: { sun: existing.sun, moon: existing.moon },
            pools: computeEclipsePools(globalEclipse.bets),
            phase: globalEclipse.phase,
            deadline: globalEclipse.deadline,
            history: globalEclipse.history
        });
    });

    socket.on('create_ec_private', () => {
        if (socket.ecRoom) socket.leave(socket.ecRoom);
        const code = generateRoomCode();
        const roomObj = {
            code,
            hostSocketId: socket.id,
            hostName: socket.myNickname || 'Chủ phòng',
            phase: 'betting',
            bets: new Map(),
            history: []
        };
        privateEclipseRooms.set(code, roomObj);

        const roomChannel = `ec_priv_${code}`;
        socket.join(roomChannel);
        socket.ecRoom = roomChannel;
        socket.ecPrivateCode = code;

        socket.emit('ec_joined', {
            mode: 'private',
            roomCode: code,
            isHost: true,
            myScore: getUserTotalScore(socket.myUserId),
            myBets: { sun: 0, moon: 0 },
            pools: { sunTotal: 0, moonTotal: 0 },
            phase: 'betting',
            deadline: null,
            history: []
        });
    });

    socket.on('join_ec_private', (rawCode) => {
        const code = (rawCode || '').trim().toUpperCase();
        const roomObj = privateEclipseRooms.get(code);
        if (!roomObj) {
            return socket.emit('toast_notice', `❌ Không tìm thấy phòng Nhật Thực mã "${code}"!`);
        }

        if (socket.ecRoom) socket.leave(socket.ecRoom);
        const roomChannel = `ec_priv_${code}`;
        socket.join(roomChannel);
        socket.ecRoom = roomChannel;
        socket.ecPrivateCode = code;

        const existing = roomObj.bets.get(socket.id) || { sun: 0, moon: 0 };
        socket.emit('ec_joined', {
            mode: 'private',
            roomCode: code,
            isHost: (roomObj.hostSocketId === socket.id),
            myScore: getUserTotalScore(socket.myUserId),
            myBets: { sun: existing.sun, moon: existing.moon },
            pools: computeEclipsePools(roomObj.bets),
            phase: roomObj.phase,
            deadline: null,
            history: roomObj.history
        });

        io.to(roomChannel).emit('ec_room_log', `👋 ${socket.myNickname || 'Người chơi'} đã bước vào Đài Quan Sát #${code}!`);
    });

    socket.on('leave_ec_room', () => {
        if (socket.ecRoom) {
            socket.leave(socket.ecRoom);
            socket.ecRoom = null;
        }
        if (socket.ecPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.ecPrivateCode);
            if (roomObj && roomObj.hostSocketId === socket.id) {
                io.to(`ec_priv_${socket.ecPrivateCode}`).emit('ec_room_closed', '🚪 Chủ phòng đã đóng Đài Quan Sát riêng.');
                privateEclipseRooms.delete(socket.ecPrivateCode);
            }
            socket.ecPrivateCode = null;
        }
    });

    // Cộng dồn chip nhiều lần vào Phe Thái Dương hoặc Nguyệt Ảnh
    socket.on('place_ec_bet', (data) => {
        const choice = data?.choice === 'moon' ? 'moon' : 'sun';
        const totalBalance = getUserTotalScore(socket.myUserId);

        let targetBetsMap = null;
        let broadcastChannel = null;

        if (socket.ecRoom === GLOBAL_ECLIPSE_ROOM) {
            if (globalEclipse.phase !== 'betting') {
                return socket.emit('toast_notice', '⏳ Đang mở Mái Vòm, đợi ván sau nhé!');
            }
            targetBetsMap = globalEclipse.bets;
            broadcastChannel = GLOBAL_ECLIPSE_ROOM;
        } else if (socket.ecPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.ecPrivateCode);
            if (!roomObj) return;
            targetBetsMap = roomObj.bets;
            broadcastChannel = `ec_priv_${roomObj.code}`;
        } else {
            return;
        }

        let entry = targetBetsMap.get(socket.id) || {
            userId: socket.myUserId,
            nickname: socket.myNickname || 'Người chơi',
            sun: 0,
            moon: 0,
            freeSun: false,
            freeMoon: false
        };

        const alreadyCommitted = entry.sun + entry.moon;
        const remainingBalance = Math.max(0, totalBalance - alreadyCommitted);

        let addAmount = 0;
        if (data?.isAllIn) {
            addAmount = remainingBalance;
            if (addAmount <= 0) {
                return socket.emit('toast_notice', '⚠️ Bạn đã dồn hết năng lượng khả dụng rồi!');
            }
        } else {
            addAmount = Math.max(0, Math.floor(Number(data?.amount) || 0));
            if (addAmount === 0) {
                if (choice === 'sun') entry.freeSun = true;
                else entry.freeMoon = true;
            } else if (addAmount > remainingBalance) {
                return socket.emit('toast_notice', `⚠️ Năng lượng khả dụng còn ${remainingBalance}đ, không đủ thả chip ${addAmount}đ!`);
            }
        }

        if (choice === 'sun') entry.sun += addAmount;
        else entry.moon += addAmount;

        targetBetsMap.set(socket.id, entry);

        const newRemaining = Math.max(0, totalBalance - (entry.sun + entry.moon));
        socket.emit('ec_my_bets_updated', {
            sun: entry.sun,
            moon: entry.moon,
            freeSun: entry.freeSun,
            freeMoon: entry.freeMoon,
            remainingBalance: newRemaining,
            cleared: false
        });

        io.to(broadcastChannel).emit('ec_pools_updated', computeEclipsePools(targetBetsMap));
    });

    // Thu hồi toàn bộ chip đã đặt trong ván hiện tại
    socket.on('clear_ec_bets', () => {
        let targetBetsMap = null;
        let broadcastChannel = null;

        if (socket.ecRoom === GLOBAL_ECLIPSE_ROOM) {
            if (globalEclipse.phase !== 'betting') return;
            targetBetsMap = globalEclipse.bets;
            broadcastChannel = GLOBAL_ECLIPSE_ROOM;
        } else if (socket.ecPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.ecPrivateCode);
            if (!roomObj) return;
            targetBetsMap = roomObj.bets;
            broadcastChannel = `ec_priv_${roomObj.code}`;
        } else {
            return;
        }

        if (targetBetsMap.has(socket.id)) {
            targetBetsMap.delete(socket.id);
            socket.emit('ec_my_bets_updated', {
                sun: 0,
                moon: 0,
                freeSun: false,
                freeMoon: false,
                remainingBalance: getUserTotalScore(socket.myUserId),
                cleared: true
            });
            io.to(broadcastChannel).emit('ec_pools_updated', computeEclipsePools(targetBetsMap));
        }
    });

    socket.on('send_ec_chat', (rawText) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 500) return;
        socket.lastMsgTime = now;

        const text = (rawText || '').trim().slice(0, 200);
        if (!text || !socket.ecRoom) return;

        io.to(socket.ecRoom).emit('receive_ec_chat', {
            senderId: socket.id,
            senderName: socket.myNickname || 'Người chơi',
            text
        });
    });

    // Chủ phòng riêng chốt ván và đưa Mái Vòm cho cả phòng tự kéo nặn
    socket.on('host_reveal_ec_private', () => {
        const code = socket.ecPrivateCode;
        const roomObj = privateEclipseRooms.get(code);
        if (!roomObj || roomObj.hostSocketId !== socket.id) return;

        const result = rollSunMoonCoins();
        roomObj.history.push(result.outcome === 'sun' ? '☀️' : '🌙');
        if (roomObj.history.length > 14) roomObj.history.shift();

        const roundLogs = settleEclipseBets(roomObj.bets, result);
        roomObj.bets.clear();

        io.to(`ec_priv_${code}`).emit('ec_private_result', {
            ...result,
            outcomeLabel: result.outcome === 'sun' ? '☀️ THÁI DƯƠNG' : '🌙 NGUYỆT ẢNH',
            history: roomObj.history,
            logs: roundLogs
        });
    });

    // ================= TÍN HIỆU VŨ TRỤ (BOTTLE) =================
    socket.on('throw_bottle', async (data) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 2000) return;
        socket.lastMsgTime = now;

        const content = (data?.content || '').trim().slice(0, 300);
        const tag = (data?.tag || 'Tâm sự').slice(0, 20);
        if (!content) return;

        const senderUserId = data?.userId || socket.myUserId;
        const senderName = (data?.nickname || socket.myNickname || 'Người lạ bí ẩn').trim().slice(0, 25);
        const senderBadge = getUserBadge(senderUserId);

        const bottleData = {
            senderUserId,
            senderName,
            senderBadge,
            tag,
            content,
            createdAt: Date.now()
        };

        if (MONGO_URI && mongoose.connection.readyState === 1) {
            await BottleModel.create(bottleData);
        } else {
            bottleData._id = 'btl_' + Date.now() + Math.random().toString(36).slice(2, 6);
            memoryBottles.push(bottleData);
            if (memoryBottles.length > 100) memoryBottles.shift();
        }

        socket.emit('bottle_thrown_ok', '🌊 Tín hiệu của bạn đã trôi ra biển lớn!');
    });

    socket.on('pick_bottle', async () => {
        const myId = socket.myUserId;
        let pool = [];

        if (MONGO_URI && mongoose.connection.readyState === 1) {
            pool = await BottleModel.find({ senderUserId: { $ne: myId } })
                .sort({ createdAt: -1 })
                .limit(30)
                .lean();
        } else {
            pool = memoryBottles.filter(b => b.senderUserId !== myId);
        }

        if (!pool || pool.length === 0) {
            return socket.emit('bottle_picked', null);
        }

        const randomBottle = pool[Math.floor(Math.random() * pool.length)];
        const senderOnline = onlineUsers.get(randomBottle.senderUserId);
        const isSenderOnline = Boolean(senderOnline && io.sockets.sockets.has(senderOnline.socketId));

        socket.emit('bottle_picked', {
            id: randomBottle._id.toString(),
            senderUserId: randomBottle.senderUserId,
            senderName: randomBottle.senderName,
            senderBadge: randomBottle.senderBadge,
            tag: randomBottle.tag,
            content: randomBottle.content,
            isOnline: isSenderOnline
        });
    });

    socket.on('reply_bottle', (data) => {
        const { targetUserId, bottleContent, replyText } = data;
        const cleanReply = (replyText || '').trim().slice(0, 300);
        if (!cleanReply) return;

        const target = onlineUsers.get(targetUserId);
        if (!target || !io.sockets.sockets.has(target.socketId)) {
            return socket.emit('toast_notice', '😴 Chủ nhân tín hiệu này vừa offline mất rồi, thử vớt tín hiệu khác nhé!');
        }
        if (socket.room || io.sockets.sockets.get(target.socketId)?.room) {
            return socket.emit('toast_notice', '⏳ Người này đang bận trò chuyện trong phòng khác!');
        }

        const targetSocket = io.sockets.sockets.get(target.socketId);
        const room = `bottle_${socket.myUserId}#${targetUserId}_${Date.now()}`;

        socket.join(room);
        targetSocket.join(room);
        socket.room = room;
        targetSocket.room = room;
        roomLikes.set(room, new Set());

        socket.userData = {
            userId: socket.myUserId,
            nickname: socket.myNickname || 'Người lạ',
            gender: 'Tín hiệu',
            school: 'Vớt tín hiệu',
            badge: getUserBadge(socket.myUserId)
        };
        targetSocket.userData = {
            userId: targetUserId,
            nickname: target.nickname,
            gender: 'Tín hiệu',
            school: 'Thả tín hiệu',
            badge: getUserBadge(targetUserId)
        };

        socket.emit('matched', {
            partner: targetSocket.userData,
            message: `🌊 Đã kết nối qua Tín hiệu: "${bottleContent}"`
        });
        targetSocket.emit('matched', {
            partner: socket.userData,
            message: `🌊 Có người vừa vớt được tín hiệu của bạn: "${bottleContent}"`
        });

        setTimeout(() => {
            targetSocket.emit('receive_message', cleanReply);
            socket.emit('system_notice', `💬 Bạn đã hồi âm: "${cleanReply}"`);
        }, 300);
    });

    // ================= BẠN BÈ & BẢNG XẾP HẠNG =================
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

    // --- ĐỒNG BỘ TRẠM NHẠC LO-FI TRONG PHÒNG CHAT 1-1 ---
    socket.on('sync_room_music', (data) => {
        if (!socket.room) return;
        const senderName = socket.userData?.nickname || socket.myNickname || 'Người lạ';
        const { action, videoId, label } = data;
        socket.to(socket.room).emit('partner_sync_music', {
            senderName,
            action,
            videoId,
            label
        });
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
        const currentRoom = socket.room;

        io.to(currentRoom).emit('receive_arena_chat', {
            senderId: socket.id,
            senderName,
            text: cleanMsg
        });

        if (currentRoom.startsWith('bot_') && socket.botProfile) {
            const botName = socket.botProfile.nickname;
            setTimeout(() => {
                if (socket.room !== currentRoom) return;
                const randomReply = botChatReplies[Math.floor(Math.random() * botChatReplies.length)];
                io.to(currentRoom).emit('receive_arena_chat', {
                    senderId: BOT_ID,
                    senderName: botName,
                    text: randomReply
                });
            }, 1500);
        }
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
            if (partner.botWaitTimer) clearTimeout(partner.botWaitTimer);

            const room = `arena_${gameType}_${partner.id}#${socket.id}`;
            socket.join(room);
            partner.join(room);
            socket.room = room;
            partner.room = room;

            socket.emit('arena_matched', { gameType, partnerName: partner.userData.nickname, partnerBadge: partner.userData.badge });
            partner.emit('arena_matched', { gameType, partnerName: socket.userData.nickname, partnerBadge: socket.userData.badge });

            if (gameType === 'word_chain') initWordChainGame(room, partner.id, 'Hệ thống', true);
            else if (gameType === 'caro') initCaroGame(room, partner.id, 'Hệ thống', true);
            else if (gameType === 'king_vn') initKingVietnameseGame(room, 'Hệ thống', true);
        } else {
            queue.push(socket);
            const names = { word_chain: 'Nối Từ', caro: 'Cờ Caro', king_vn: 'Vua Tiếng Việt' };
            socket.emit('arena_waiting', `Đang tìm đối thủ thách đấu môn ${names[gameType]}...`);

            socket.botWaitTimer = setTimeout(() => {
                const idx = queue.findIndex(u => u.id === socket.id);
                if (idx === -1 || socket.room) return;
                queue.splice(idx, 1);

                const bot = getRandomBotProfile();
                const room = `bot_${gameType}_${socket.id}`;
                socket.join(room);
                socket.room = room;
                socket.botProfile = bot;

                socket.emit('arena_matched', {
                    gameType,
                    partnerName: bot.nickname,
                    partnerBadge: bot.badge
                });

                startBotGameSession(room, socket, bot, gameType);
            }, 8000);
        }
    });

    socket.on('play_again_arena', (gameType) => {
        if (!socket.room) {
            return socket.emit('toast_notice', '⚠️ Đối phương đã rời phòng, hãy tìm trận mới!');
        }
        if (roomGames.has(socket.room)) {
            return socket.emit('toast_notice', 'Trận đấu vẫn đang diễn ra!');
        }

        if (socket.room.startsWith('bot_') && socket.botProfile) {
            io.to(socket.room).emit('arena_rematch_started', { gameType, starterName: socket.userData?.nickname || 'Bạn' });
            return startBotGameSession(socket.room, socket, socket.botProfile, gameType);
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
        if (game.isBot) return game.handlePlayerCaro(index);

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
        if (game.isBot) return game.handlePlayerWord(rawWord);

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

        if (game.isBot) {
            const loserName = socket.userData?.nickname || 'Bạn';
            recordLoss(socket.userData?.userId, loserName, game.type);
            socket.emit('minigame_force_ended', {
                reason: `🏳️ ${loserName} đã đầu hàng! Bot AI giành chiến thắng!`,
                gameType: game.type,
                isChallengeMode: true
            });
            roomGames.delete(socket.room);
            return;
        }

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
        if (socket.botWaitTimer) clearTimeout(socket.botWaitTimer);

        waitingUsers = waitingUsers.filter(u => u.id !== socket.id);
        Object.keys(waitingArenaQueues).forEach(k => {
            waitingArenaQueues[k] = waitingArenaQueues[k].filter(u => u.id !== socket.id);
        });

        if (socket.room) {
            const game = roomGames.get(socket.room);
            if (game && game.timer) clearTimeout(game.timer);
            const wasChallenge = game?.isChallengeMode || socket.room.startsWith('arena_') || socket.room.startsWith('bot_') || socket.room.startsWith('direct_word') || socket.room.startsWith('direct_caro') || socket.room.startsWith('direct_king');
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
            socket.botProfile = null;
        }
    };

    socket.on('leave_chat', handleLeaveRoomOnly);
    socket.on('disconnect', () => {
        handleLeaveRoomOnly();
        if (socket.ecPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.ecPrivateCode);
            if (roomObj && roomObj.hostSocketId === socket.id) {
                io.to(`ec_priv_${socket.ecPrivateCode}`).emit('ec_room_closed', '🚪 Chủ phòng đã thoát, Đài Quan Sát riêng đóng lại.');
                privateEclipseRooms.delete(socket.ecPrivateCode);
            }
        }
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