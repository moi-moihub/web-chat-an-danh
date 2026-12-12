const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// ================= NẠP TỪ ĐIỂN TỪ FILE vietnamese-words.txt =================
const WORD_DICTIONARY = new Set([
    'thanh xuân', 'trà sữa', 'tình yêu', 'hạnh phúc', 'mặt trời', 'mặt trăng', 'vũ trụ', 'bình yên', 'nhiệt huyết', 'cảm xúc', 'nhật thực'
]);

function loadVietnameseDictionary() {
    const possiblePaths = [
        path.join(__dirname, 'vietnamese-words.txt'),
        path.join(__dirname, 'public', 'vietnamese-words.txt'),
        path.join(__dirname, 'data', 'vietnamese-words.txt')
    ];

    for (const filePath of possiblePaths) {
        if (fs.existsSync(filePath)) {
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                const lines = raw.split(/\r?\n/);
                for (const line of lines) {
                    const clean = line.trim().toLowerCase().replace(/^["',]+|["',]+$/g, '').replace(/\s+/g, ' ');
                    if (clean && clean.split(' ').length === 2) {
                        WORD_DICTIONARY.add(clean);
                    }
                }
                console.log(`📚 Đã nạp ${WORD_DICTIONARY.size} từ tiếng Việt hợp lệ vào từ điển.`);
                return;
            } catch (err) {
                console.error('⚠️ Lỗi đọc file vietnamese-words.txt:', err.message);
            }
        }
    }
    console.log(`📚 Đang dùng từ điển dự phòng (${WORD_DICTIONARY.size} từ).`);
}
loadVietnameseDictionary();

// ================= SCHEMA & DỮ LIỆU NGƯỜI DÙNG =================
const UserSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true },
    nickname: { type: String, default: 'Người lạ' },
    score: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    played: { type: Number, default: 0 },
    streak: { type: Number, default: 0 },
    games: {
        word_chain: { type: Number, default: 0 },
        caro: { type: Number, default: 0 },
        king_vn: { type: Number, default: 0 },
        eclipse: { type: Number, default: 0 }
    },
    daily: {
        key: String,
        score: { type: Number, default: 0 },
        wins: { type: Number, default: 0 },
        played: { type: Number, default: 0 },
        games: {
            word_chain: { type: Number, default: 0 },
            caro: { type: Number, default: 0 },
            king_vn: { type: Number, default: 0 },
            eclipse: { type: Number, default: 0 }
        }
    },
    weekly: {
        key: String,
        score: { type: Number, default: 0 },
        wins: { type: Number, default: 0 },
        played: { type: Number, default: 0 },
        games: {
            word_chain: { type: Number, default: 0 },
            caro: { type: Number, default: 0 },
            king_vn: { type: Number, default: 0 },
            eclipse: { type: Number, default: 0 }
        }
    },
    monthly: {
        key: String,
        score: { type: Number, default: 0 },
        wins: { type: Number, default: 0 },
        played: { type: Number, default: 0 },
        games: {
            word_chain: { type: Number, default: 0 },
            caro: { type: Number, default: 0 },
            king_vn: { type: Number, default: 0 },
            eclipse: { type: Number, default: 0 }
        }
    },
    friends: [String]
});

const UserModel = mongoose.model('User', UserSchema);
const memoryUsers = new Map();

function getTimeKeys() {
    const now = new Date(Date.now() + 7 * 3600 * 1000); // UTC+7
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const dayKey = `${y}-${m}-${d}`;
    const monthKey = `${y}-${m}`;

    const temp = new Date(Date.UTC(y, now.getUTCMonth(), now.getUTCDate()));
    const dayNum = temp.getUTCDay() || 7;
    temp.setUTCDate(temp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((temp - yearStart) / 86400000) + 1) / 7);
    const weekKey = `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;

    return { dayKey, weekKey, monthKey };
}

function createEmptyPeriod(key) {
    return {
        key,
        score: 0,
        wins: 0,
        played: 0,
        games: { word_chain: 0, caro: 0, king_vn: 0, eclipse: 0 }
    };
}

function ensureUserPeriods(user) {
    const { dayKey, weekKey, monthKey } = getTimeKeys();
    if (!user.games) user.games = { word_chain: 0, caro: 0, king_vn: 0, eclipse: 0 };
    if (typeof user.games.eclipse !== 'number') user.games.eclipse = 0;

    if (!user.daily || user.daily.key !== dayKey) user.daily = createEmptyPeriod(dayKey);
    if (!user.weekly || user.weekly.key !== weekKey) user.weekly = createEmptyPeriod(weekKey);
    if (!user.monthly || user.monthly.key !== monthKey) user.monthly = createEmptyPeriod(monthKey);
}

// ================= KẾT NỐI MONGODB & KHÔI PHỤC TỰ ĐỘNG 40 HỒ SƠ CŨ =================
const MONGO_URI = process.env.MONGO_URI || '';

async function restoreLegacyProfilesFromMongo() {
    try {
        const db = mongoose.connection.db;
        const collections = await db.listCollections().toArray();
        const { dayKey, weekKey, monthKey } = getTimeKeys();
        let restoredCount = 0;

        for (const colInfo of collections) {
            const colName = colInfo.name;
            if (colName.startsWith('system.')) continue;

            const docs = await db.collection(colName).find({}).toArray();
            for (const doc of docs) {
                // Nhận diện document hồ sơ người chơi từ schema cũ hoặc hiện tại
                const rawScore = Number(doc.score ?? doc.points ?? doc.totalScore ?? doc.pts ?? 0);
                const rawName = doc.nickname || doc.name || doc.username || doc.playerName;
                const rawId = doc.userId || doc.playerId || doc.uid || (doc._id ? doc._id.toString() : null);

                if (!rawId || (!rawName && rawScore === 0)) continue;

                let existing = await UserModel.findOne({ userId: String(rawId) });
                if (!existing) {
                    const legacyGames = {
                        word_chain: Number(doc.games?.word_chain ?? doc.wordChainScore ?? doc.word_chain ?? 0),
                        caro: Number(doc.games?.caro ?? doc.caroScore ?? doc.caro ?? 0),
                        king_vn: Number(doc.games?.king_vn ?? doc.kingVnScore ?? doc.king_vn ?? 0),
                        eclipse: Number(doc.games?.eclipse ?? 0)
                    };

                    existing = new UserModel({
                        userId: String(rawId),
                        nickname: String(rawName || 'Cao thủ ẩn danh').slice(0, 25),
                        score: rawScore,
                        wins: Number(doc.wins ?? doc.winCount ?? 0),
                        played: Number(doc.played ?? doc.matchCount ?? doc.wins ?? 0),
                        streak: Number(doc.streak ?? 0),
                        games: legacyGames,
                        daily: doc.daily?.key === dayKey ? doc.daily : { ...createEmptyPeriod(dayKey), score: rawScore, wins: Number(doc.wins ?? 0), played: Number(doc.played ?? 0), games: legacyGames },
                        weekly: doc.weekly?.key === weekKey ? doc.weekly : { ...createEmptyPeriod(weekKey), score: rawScore, wins: Number(doc.wins ?? 0), played: Number(doc.played ?? 0), games: legacyGames },
                        monthly: doc.monthly?.key === monthKey ? doc.monthly : { ...createEmptyPeriod(monthKey), score: rawScore, wins: Number(doc.wins ?? 0), played: Number(doc.played ?? 0), games: legacyGames },
                        friends: Array.isArray(doc.friends) ? doc.friends : []
                    });
                    await existing.save();
                } else if (rawScore > (existing.score || 0)) {
                    // Nếu collection khác có điểm cao hơn, cập nhật bảo toàn điểm cao nhất
                    existing.score = rawScore;
                    if (rawName) existing.nickname = String(rawName).slice(0, 25);
                    await existing.save();
                }

                memoryUsers.set(existing.userId, existing.toObject());
                restoredCount++;
            }
        }

        console.log(`📦 Đã khôi phục ${restoredCount} hồ sơ người chơi từ MongoDB.`);
    } catch (err) {
        console.error('⚠️ Lỗi khi quét khôi phục hồ sơ MongoDB:', err.message);
    }
}

if (MONGO_URI) {
    mongoose.connect(MONGO_URI)
        .then(async () => {
            console.log('✅ Đã kết nối thành công tới MongoDB Atlas!');
            await restoreLegacyProfilesFromMongo();
        })
        .catch(err => console.error('❌ Lỗi kết nối MongoDB:', err.message));
} else {
    console.log('⚠️ Chưa cấu hình MONGO_URI, dữ liệu sẽ lưu tạm trên RAM.');
}

async function getOrCreateUser(userId, nickname) {
    if (!userId) return null;
    if (MONGO_URI && mongoose.connection.readyState === 1) {
        let user = await UserModel.findOne({ userId });
        if (!user) {
            const { dayKey, weekKey, monthKey } = getTimeKeys();
            user = new UserModel({
                userId,
                nickname: nickname || 'Người lạ',
                daily: createEmptyPeriod(dayKey),
                weekly: createEmptyPeriod(weekKey),
                monthly: createEmptyPeriod(monthKey)
            });
        } else if (nickname) {
            user.nickname = nickname;
        }
        ensureUserPeriods(user);
        await user.save();
        memoryUsers.set(userId, user.toObject());
        return user;
    } else {
        let user = memoryUsers.get(userId);
        if (!user) {
            const { dayKey, weekKey, monthKey } = getTimeKeys();
            user = {
                userId,
                nickname: nickname || 'Người lạ',
                score: 0,
                wins: 0,
                played: 0,
                streak: 0,
                games: { word_chain: 0, caro: 0, king_vn: 0, eclipse: 0 },
                daily: createEmptyPeriod(dayKey),
                weekly: createEmptyPeriod(weekKey),
                monthly: createEmptyPeriod(monthKey),
                friends: []
            };
            memoryUsers.set(userId, user);
        } else if (nickname) {
            user.nickname = nickname;
        }
        ensureUserPeriods(user);
        return user;
    }
}

async function getUserTotalScore(userId) {
    const u = await getOrCreateUser(userId);
    return u ? Math.max(0, u.score || 0) : 0;
}

function getNightMultiplier() {
    const now = new Date(Date.now() + 7 * 3600 * 1000);
    const h = now.getUTCHours();
    return (h >= 21 || h < 1) ? 2 : 1;
}

function computeBadge(score) {
    if (score >= 1000) return '👑 Huyền Thoại Chill';
    if (score >= 500) return '🔥 Cao Thủ Bất Bại';
    if (score >= 200) return '⚡ Chiến Thần Tốc Độ';
    if (score >= 50) return '🌟 Dân Chơi Hệ Chill';
    return '🌱 Tân Binh Chill';
}

async function updateUserPoints(userId, nickname, gameType, deltaPoints, isWin, countMatch = true) {
    if (!userId || userId.startsWith('BOT_')) return;
    const user = await getOrCreateUser(userId, nickname);
    if (!user) return;

    ensureUserPeriods(user);

    const newTotalScore = Math.max(0, (user.score || 0) + deltaPoints);
    const actualDelta = newTotalScore - (user.score || 0);
    user.score = newTotalScore;

    if (countMatch) {
        user.played = (user.played || 0) + 1;
        if (isWin) {
            user.wins = (user.wins || 0) + 1;
            user.streak = (user.streak || 0) + 1;
        } else {
            user.streak = 0;
        }
    }

    if (gameType && user.games[gameType] !== undefined) {
        user.games[gameType] = Math.max(0, (user.games[gameType] || 0) + actualDelta);
    }

    ['daily', 'weekly', 'monthly'].forEach(p => {
        user[p].score = Math.max(0, (user[p].score || 0) + actualDelta);
        if (countMatch) {
            user[p].played = (user[p].played || 0) + 1;
            if (isWin) user[p].wins = (user[p].wins || 0) + 1;
        }
        if (gameType && user[p].games[gameType] !== undefined) {
            user[p].games[gameType] = Math.max(0, (user[p].games[gameType] || 0) + actualDelta);
        }
    });

    if (MONGO_URI && mongoose.connection.readyState === 1) {
        user.markModified('games');
        user.markModified('daily');
        user.markModified('weekly');
        user.markModified('monthly');
        await user.save();
        memoryUsers.set(userId, user.toObject());
    }
}

// ================= DỮ LIỆU HỎI NHANH & VUA TIẾNG VIỆT =================
const STARTER_WORDS = ['thanh xuân', 'trà sữa', 'tình yêu', 'hạnh phúc', 'mặt trời', 'mặt trăng', 'vũ trụ', 'bình yên', 'nhiệt huyết', 'cảm xúc'];

const ICEBREAKERS = [
    'Nếu ngày mai thức dậy với 10 tỷ trong tài khoản, việc đầu tiên bạn làm là gì?',
    'Món ăn nào bạn có thể ăn cả tuần không chán, và món nào bạn ghét nhất?',
    'Kỷ niệm "đội quần" nhớ đời nhất thời đi học của bạn là gì?',
    'Bạn thuộc hệ ngủ sớm dậy sớm hay cú đêm thức tới 3h sáng?',
    'Nếu được chọn 1 siêu năng lực (tàng hình, đọc suy nghĩ, dịch chuyển tức thời), bạn chọn cái nào?',
    'Bài hát nào dạo này bạn nghe đi nghe lại nhiều nhất?',
    'Điều gì ở người đối diện khiến bạn có thiện cảm ngay lần đầu nói chuyện?'
];

const KING_VN_PHRASES = [
    'MẶT TRỜI MẶT TRĂNG',
    'THANH XUÂN RỰC RỠ',
    'TRÀ SỮA TRÂN CHÂU',
    'CÚ ĐÊM TÂM SỰ',
    'VUA TIẾNG VIỆT',
    'NHẬT THỰC TOÀN PHẦN',
    'BÌNH YÊN TRONG TÂM',
    'CHIẾN THẦN BẮT TREND',
    'HẠNH PHÚC GIẢN ĐƠN',
    'ĐỒNG ĐIỆU TÂM HỒN'
];

function scramblePhrase(phrase) {
    const chars = phrase.replace(/\s+/g, '').split('');
    for (let i = chars.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join(' / ');
}

// ================= TRẠNG THÁI CHUNG HỆ THỐNG =================
const onlineUsers = new Map();
const waitingQueue = [];
const arenaQueues = { word_chain: [], caro: [], king_vn: [] };
const activeGames = new Map();
const roomLikes = new Map();

let weeklyTopic = {
    question: 'Điều gì khiến bạn vui nhất trong tuần này? Chia sẻ ẩn danh cùng mọi người nhé!',
    updatedBy: 'SonNamChill',
    updatedAt: 'Tuần này'
};
const communityMessages = [];

// ================= BỘ MÔN NHẬT THỰC (THÁI DƯƠNG ☀️ - NGUYỆT ẢNH 🌙) =================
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

const GLOBAL_ECLIPSE_ROOM = 'eclipse_community_247';
const globalEclipse = {
    phase: 'betting',
    deadline: Date.now() + 12000,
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

    setTimeout(async () => {
        globalEclipse.phase = 'revealing';
        globalEclipse.deadline = Date.now() + 4000;

        const result = rollSunMoonCoins();
        globalEclipse.history.push(result.outcome === 'sun' ? '☀️' : '🌙');
        if (globalEclipse.history.length > 14) globalEclipse.history.shift();

        const roundLogs = [];
        for (const [sid, bet] of globalEclipse.bets.entries()) {
            const s = io.sockets.sockets.get(sid);
            const isWin = (bet.choice === result.outcome);
            const choiceText = bet.choice === 'sun' ? '☀️ Thái Dương' : '🌙 Nguyệt Ảnh';

            if (isWin) {
                const reward = bet.amount === 0 ? 5 : bet.amount;
                await updateUserPoints(bet.userId, bet.nickname, 'eclipse', reward, true, true);
                roundLogs.push(`🎉 ${bet.nickname} (${choiceText} • ${bet.amount}đ) ➔ +${reward}đ`);
            } else {
                if (bet.amount > 0) {
                    await updateUserPoints(bet.userId, bet.nickname, 'eclipse', -bet.amount, false, true);
                }
                roundLogs.push(`💫 ${bet.nickname} (${choiceText} • ${bet.amount}đ) ➔ -${bet.amount}đ`);
            }

            if (s) {
                const newScore = await getUserTotalScore(bet.userId);
                s.emit('ec_my_score_update', newScore);
            }
        }

        io.to(GLOBAL_ECLIPSE_ROOM).emit('ec_community_result', {
            ...result,
            outcomeLabel: result.outcome === 'sun' ? '☀️ THÁI DƯƠNG' : '🌙 NGUYỆT ẢNH',
            history: globalEclipse.history,
            logs: roundLogs
        });

        setTimeout(startGlobalEclipseLoop, 4000);
    }, 12000);
}
startGlobalEclipseLoop();

const privateEclipseRooms = new Map();

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return privateEclipseRooms.has(code) ? generateRoomCode() : code;
}

// ================= LOGIC MINI-GAMES ĐẤU TRƯỜNG & CHAT 1-1 =================
function clearRoomGame(room) {
    const game = activeGames.get(room);
    if (game && game.timer) clearTimeout(game.timer);
    if (game && game.botTimer) clearTimeout(game.botTimer);
    activeGames.delete(room);
}

function startWordChain(room, p1Socket, p2Socket, isChallengeMode, isBot = false) {
    clearRoomGame(room);
    const firstWord = STARTER_WORDS[Math.floor(Math.random() * STARTER_WORDS.length)];
    const turnId = p1Socket.id;
    const deadline = Date.now() + 15000;

    const state = {
        type: 'word_chain',
        room,
        p1: p1Socket.id,
        p2: isBot ? 'BOT_WORD' : p2Socket.id,
        isBot,
        isChallengeMode,
        currentWord: firstWord,
        usedWords: new Set([firstWord]),
        turnId,
        deadline,
        timer: null,
        botTimer: null
    };
    activeGames.set(room, state);

    io.to(room).emit('word_chain_started', {
        starterName: p1Socket.myNickname || 'Người chơi',
        word: firstWord,
        turnId,
        deadline,
        isChallengeMode
    });

    scheduleWordTurnTimeout(room);
}

function scheduleWordTurnTimeout(room) {
    const state = activeGames.get(room);
    if (!state || state.type !== 'word_chain') return;
    if (state.timer) clearTimeout(state.timer);

    state.timer = setTimeout(async () => {
        const s = activeGames.get(room);
        if (!s) return;
        const loserId = s.turnId;
        const winnerId = loserId === s.p1 ? s.p2 : s.p1;
        const winnerSocket = io.sockets.sockets.get(winnerId);
        const loserSocket = io.sockets.sockets.get(loserId);

        const mult = getNightMultiplier();
        const pts = 15 * mult;

        if (winnerSocket && winnerSocket.myUserId) {
            await updateUserPoints(winnerSocket.myUserId, winnerSocket.myNickname, 'word_chain', pts, true, true);
        }
        if (loserSocket && loserSocket.myUserId) {
            await updateUserPoints(loserSocket.myUserId, loserSocket.myNickname, 'word_chain', 0, false, true);
        }

        const winnerName = winnerId.startsWith('BOT_') ? '🤖 Bot Từ Điển' : (winnerSocket?.myNickname || 'Đối thủ');
        io.to(room).emit('word_chain_ended', {
            reason: `⏰ Hết 15 giây! ${winnerName} giành chiến thắng (+${pts}đ)!`,
            isChallengeMode: s.isChallengeMode
        });
        clearRoomGame(room);
    }, 15500);
}

function triggerBotWordMove(room) {
    const state = activeGames.get(room);
    if (!state || state.type !== 'word_chain' || !state.isBot) return;

    state.botTimer = setTimeout(() => {
        const s = activeGames.get(room);
        if (!s || s.turnId !== 'BOT_WORD') return;

        const tail = s.currentWord.split(' ')[1];
        const candidates = [...WORD_DICTIONARY].filter(w => w.startsWith(tail + ' ') && !s.usedWords.has(w));
        if (candidates.length === 0) {
            const p1Sock = io.sockets.sockets.get(s.p1);
            const pts = 15 * getNightMultiplier();
            if (p1Sock && p1Sock.myUserId) {
                updateUserPoints(p1Sock.myUserId, p1Sock.myNickname, 'word_chain', pts, true, true);
            }
            io.to(room).emit('word_chain_ended', {
                reason: `🤖 Bot Từ Điển bí từ! Bạn thắng thuyết phục (+${pts}đ)!`,
                isChallengeMode: s.isChallengeMode
            });
            clearRoomGame(room);
            return;
        }

        const chosen = candidates[Math.floor(Math.random() * candidates.length)];
        s.usedWords.add(chosen);
        s.currentWord = chosen;
        s.turnId = s.p1;
        s.deadline = Date.now() + 15000;

        io.to(room).emit('word_chain_update', {
            playerName: '🤖 Bot Từ Điển',
            word: chosen,
            pts: 0,
            turnId: s.turnId,
            deadline: s.deadline,
            isChallengeMode: s.isChallengeMode
        });
        scheduleWordTurnTimeout(room);
    }, 1800);
}

function checkCaroWin(board, size, idx, symbol) {
    const r = Math.floor(idx / size);
    const c = idx % size;
    const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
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

function startCaroGame(room, p1Socket, p2Socket, isChallengeMode, isBot = false) {
    clearRoomGame(room);
    const size = 30;
    const p2Id = isBot ? 'BOT_CARO' : p2Socket.id;
    const symbols = { [p1Socket.id]: 'X', [p2Id]: 'O' };
    const deadline = Date.now() + 20000;

    const state = {
        type: 'caro',
        room,
        size,
        board: Array(size * size).fill(''),
        p1: p1Socket.id,
        p2: p2Id,
        isBot,
        isChallengeMode,
        symbols,
        turnId: p1Socket.id,
        deadline,
        timer: null,
        botTimer: null
    };
    activeGames.set(room, state);

    io.to(room).emit('caro_started', {
        starterName: p1Socket.myNickname || 'Người chơi',
        size,
        symbols,
        turnId: state.turnId,
        deadline,
        isChallengeMode
    });

    scheduleCaroTimeout(room);
}

function scheduleCaroTimeout(room) {
    const state = activeGames.get(room);
    if (!state || state.type !== 'caro') return;
    if (state.timer) clearTimeout(state.timer);

    state.timer = setTimeout(async () => {
        const s = activeGames.get(room);
        if (!s) return;
        const loserId = s.turnId;
        const winnerId = loserId === s.p1 ? s.p2 : s.p1;
        const winnerSocket = io.sockets.sockets.get(winnerId);
        const loserSocket = io.sockets.sockets.get(loserId);

        const pts = 20 * getNightMultiplier();
        if (winnerSocket && winnerSocket.myUserId) {
            await updateUserPoints(winnerSocket.myUserId, winnerSocket.myNickname, 'caro', pts, true, true);
        }
        if (loserSocket && loserSocket.myUserId) {
            await updateUserPoints(loserSocket.myUserId, loserSocket.myNickname, 'caro', 0, false, true);
        }

        const winnerName = winnerId.startsWith('BOT_') ? '🤖 Bot Kỳ Thủ' : (winnerSocket?.myNickname || 'Đối thủ');
        io.to(room).emit('caro_ended', {
            reason: `⏰ Hết 20 giây suy nghĩ! ${winnerName} thắng (+${pts}đ)!`,
            isChallengeMode: s.isChallengeMode
        });
        clearRoomGame(room);
    }, 20500);
}

function triggerBotCaroMove(room) {
    const state = activeGames.get(room);
    if (!state || state.type !== 'caro' || !state.isBot) return;

    state.botTimer = setTimeout(async () => {
        const s = activeGames.get(room);
        if (!s || s.turnId !== 'BOT_CARO') return;

        const size = s.size;
        const candidates = [];
        for (let i = 0; i < size * size; i++) {
            if (s.board[i] !== '') {
                const r = Math.floor(i / size), c = i % size;
                for (let dr = -1; dr <= 1; dr++) {
                    for (let dc = -1; dc <= 1; dc++) {
                        const nr = r + dr, nc = c + dc;
                        const ni = nr * size + nc;
                        if (nr >= 0 && nr < size && nc >= 0 && nc < size && s.board[ni] === '') {
                            candidates.push(ni);
                        }
                    }
                }
            }
        }
        const moveIdx = candidates.length > 0
            ? candidates[Math.floor(Math.random() * candidates.length)]
            : Math.floor((size * size) / 2);

        s.board[moveIdx] = 'O';
        if (checkCaroWin(s.board, size, moveIdx, 'O')) {
            const p1Sock = io.sockets.sockets.get(s.p1);
            if (p1Sock && p1Sock.myUserId) {
                await updateUserPoints(p1Sock.myUserId, p1Sock.myNickname, 'caro', 0, false, true);
            }
            io.to(room).emit('caro_update', { index: moveIdx, symbol: 'O', turnId: s.p1, isChallengeMode: s.isChallengeMode });
            io.to(room).emit('caro_ended', { reason: '🤖 Bot Kỳ Thủ đã xếp đủ 5 quân O và chiến thắng!', isChallengeMode: s.isChallengeMode });
            clearRoomGame(room);
            return;
        }

        s.turnId = s.p1;
        s.deadline = Date.now() + 20000;
        io.to(room).emit('caro_update', {
            index: moveIdx,
            symbol: 'O',
            turnId: s.turnId,
            deadline: s.deadline,
            isChallengeMode: s.isChallengeMode
        });
        scheduleCaroTimeout(room);
    }, 1200);
}

function startKingVNGame(room, p1Socket, p2Socket, isChallengeMode, isBot = false) {
    clearRoomGame(room);
    const answer = KING_VN_PHRASES[Math.floor(Math.random() * KING_VN_PHRASES.length)];
    const scrambled = scramblePhrase(answer);
    const deadline = Date.now() + 60000;

    const state = {
        type: 'king_vn',
        room,
        p1: p1Socket.id,
        p2: isBot ? 'BOT_KING' : p2Socket.id,
        isBot,
        isChallengeMode,
        answer,
        scrambled,
        deadline,
        timer: null
    };
    activeGames.set(room, state);

    io.to(room).emit('king_vn_started', {
        starterName: p1Socket.myNickname || 'Người chơi',
        scrambled,
        deadline,
        isChallengeMode
    });

    state.timer = setTimeout(() => {
        const s = activeGames.get(room);
        if (!s) return;
        io.to(room).emit('king_vn_ended', {
            reason: `⏰ Hết 60 giây! Đáp án chính xác là: "${s.answer}".`,
            isChallengeMode: s.isChallengeMode
        });
        clearRoomGame(room);
    }, 60500);
}

// ================= SOCKET.IO KẾT NỐI CHÍNH =================
io.on('connection', (socket) => {
    socket.myUserId = null;
    socket.myNickname = 'Người lạ';
    socket.room = null;
    socket.xdRoom = null;
    socket.xdPrivateCode = null;
    socket.lastMsgTime = 0;

    io.emit('online_count', io.engine.clientsCount);

    socket.emit('community_init', {
        topic: weeklyTopic,
        messages: communityMessages.slice(-40)
    });

    socket.on('register_user', async (data) => {
        if (!data || !data.userId) return;
        socket.myUserId = data.userId;
        if (data.nickname) socket.myNickname = data.nickname.trim().slice(0, 25);

        onlineUsers.set(socket.myUserId, {
            socketId: socket.id,
            nickname: socket.myNickname
        });

        const user = await getOrCreateUser(socket.myUserId, socket.myNickname);
        if (user) {
            socket.emit('my_badge_data', computeBadge(user.score || 0));
        }
    });

    // ================= SỰ KIỆN ĐÀI QUAN SÁT NHẬT THỰC (2 CHẾ ĐỘ) =================
    socket.on('join_ec_community', async () => {
        if (socket.xdRoom) socket.leave(socket.xdRoom);
        socket.join(GLOBAL_ECLIPSE_ROOM);
        socket.xdRoom = GLOBAL_ECLIPSE_ROOM;
        socket.xdPrivateCode = null;

        const myScore = await getUserTotalScore(socket.myUserId);
        socket.emit('ec_joined', {
            mode: 'community',
            roomCode: 'ĐÀI CỘNG ĐỒNG 24/7',
            isHost: false,
            myScore,
            phase: globalEclipse.phase,
            deadline: globalEclipse.deadline,
            history: globalEclipse.history
        });
    });

    socket.on('create_ec_private', async () => {
        if (socket.xdRoom) socket.leave(socket.xdRoom);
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
        socket.xdRoom = roomChannel;
        socket.xdPrivateCode = code;

        const myScore = await getUserTotalScore(socket.myUserId);
        socket.emit('ec_joined', {
            mode: 'private',
            roomCode: code,
            isHost: true,
            myScore,
            phase: 'betting',
            deadline: null,
            history: []
        });
    });

    socket.on('join_ec_private', async (rawCode) => {
        const code = (rawCode || '').trim().toUpperCase();
        const roomObj = privateEclipseRooms.get(code);
        if (!roomObj) {
            return socket.emit('toast_notice', `❌ Không tìm thấy phòng Nhật Thực mã "${code}"!`);
        }

        if (socket.xdRoom) socket.leave(socket.xdRoom);
        const roomChannel = `ec_priv_${code}`;
        socket.join(roomChannel);
        socket.xdRoom = roomChannel;
        socket.xdPrivateCode = code;

        const myScore = await getUserTotalScore(socket.myUserId);
        socket.emit('ec_joined', {
            mode: 'private',
            roomCode: code,
            isHost: (roomObj.hostSocketId === socket.id),
            myScore,
            phase: roomObj.phase,
            deadline: null,
            history: roomObj.history
        });

        io.to(roomChannel).emit('ec_room_log', `👋 ${socket.myNickname || 'Người chơi'} đã bước vào Đài Quan Sát #${code}!`);
    });

    socket.on('leave_ec_room', () => {
        if (socket.xdRoom) {
            socket.leave(socket.xdRoom);
            socket.xdRoom = null;
        }
        if (socket.xdPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.xdPrivateCode);
            if (roomObj && roomObj.hostSocketId === socket.id) {
                io.to(`ec_priv_${socket.xdPrivateCode}`).emit('ec_room_closed', '🚪 Chủ phòng đã đóng Đài Quan Sát riêng.');
                privateEclipseRooms.delete(socket.xdPrivateCode);
            }
            socket.xdPrivateCode = null;
        }
    });

    socket.on('place_ec_bet', async (data) => {
        const choice = data?.choice === 'moon' ? 'moon' : 'sun';
        const currentScore = await getUserTotalScore(socket.myUserId);

        let amount = 0;
        if (data?.isAllIn) {
            amount = currentScore;
        } else {
            const allowed = [0, 10, 25, 50, 100];
            amount = Number(data?.amount) || 0;
            if (!allowed.includes(amount)) amount = 10;
        }

        if (amount > currentScore) {
            return socket.emit('toast_notice', `⚠️ Bạn chỉ có ${currentScore}đ, không đủ đặt mức ${amount}đ!`);
        }

        const betPayload = {
            userId: socket.myUserId,
            nickname: socket.myNickname || 'Người chơi',
            choice,
            amount
        };
        const choiceLabel = choice === 'sun' ? '☀️ THÁI DƯƠNG' : '🌙 NGUYỆT ẢNH';
        const amtLabel = data?.isAllIn && amount > 0 ? `ALL-IN ${amount}đ` : `${amount}đ`;

        if (socket.xdRoom === GLOBAL_ECLIPSE_ROOM) {
            if (globalEclipse.phase !== 'betting') {
                return socket.emit('toast_notice', '⏳ Đang khai mở thiên tượng, vui lòng đợi nhịp sau!');
            }
            globalEclipse.bets.set(socket.id, betPayload);
            socket.emit('ec_bet_ok', { ...betPayload, amtLabel });
            io.to(GLOBAL_ECLIPSE_ROOM).emit('ec_room_log', `✨ ${betPayload.nickname} chọn ${choiceLabel} (${amtLabel})`);
        } else if (socket.xdPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.xdPrivateCode);
            if (!roomObj || roomObj.phase !== 'betting') return;
            roomObj.bets.set(socket.id, betPayload);
            socket.emit('ec_bet_ok', { ...betPayload, amtLabel });
            io.to(`ec_priv_${roomObj.code}`).emit('ec_room_log', `✨ ${betPayload.nickname} chọn ${choiceLabel} (${amtLabel})`);
        }
    });

    socket.on('send_ec_chat', (rawText) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 500) return;
        socket.lastMsgTime = now;

        const text = (rawText || '').trim().slice(0, 200);
        if (!text || !socket.xdRoom) return;

        io.to(socket.xdRoom).emit('receive_ec_chat', {
            senderId: socket.id,
            senderName: socket.myNickname || 'Người chơi',
            text
        });
    });

    socket.on('host_reveal_ec_private', async () => {
        const code = socket.xdPrivateCode;
        const roomObj = privateEclipseRooms.get(code);
        if (!roomObj || roomObj.hostSocketId !== socket.id) return;

        const result = rollSunMoonCoins();
        roomObj.history.push(result.outcome === 'sun' ? '☀️' : '🌙');
        if (roomObj.history.length > 14) roomObj.history.shift();

        const roundLogs = [];
        for (const [sid, bet] of roomObj.bets.entries()) {
            const s = io.sockets.sockets.get(sid);
            const isWin = (bet.choice === result.outcome);
            const choiceText = bet.choice === 'sun' ? '☀️ Thái Dương' : '🌙 Nguyệt Ảnh';

            if (isWin) {
                const reward = bet.amount === 0 ? 5 : bet.amount;
                await updateUserPoints(bet.userId, bet.nickname, 'eclipse', reward, true, true);
                roundLogs.push(`🎉 ${bet.nickname} (${choiceText} • ${bet.amount}đ) ➔ +${reward}đ`);
            } else {
                if (bet.amount > 0) {
                    await updateUserPoints(bet.userId, bet.nickname, 'eclipse', -bet.amount, false, true);
                }
                roundLogs.push(`💫 ${bet.nickname} (${choiceText} • ${bet.amount}đ) ➔ -${bet.amount}đ`);
            }

            if (s) {
                const newScore = await getUserTotalScore(bet.userId);
                s.emit('ec_my_score_update', newScore);
            }
        }

        roomObj.bets.clear();
        io.to(`ec_priv_${code}`).emit('ec_private_result', {
            ...result,
            outcomeLabel: result.outcome === 'sun' ? '☀️ THÁI DƯƠNG' : '🌙 NGUYỆT ẢNH',
            history: roomObj.history,
            logs: roundLogs
        });
    });

    // ================= BẢNG XẾP HẠNG & DANH HIỆU =================
    socket.on('get_leaderboard', async (data) => {
        const timeframe = data?.timeframe || 'today';
        const reqUserId = data?.userId || socket.myUserId;
        const { dayKey, weekKey, monthKey } = getTimeKeys();

        let allUsers = [];
        if (MONGO_URI && mongoose.connection.readyState === 1) {
            allUsers = await UserModel.find({}).lean();
        } else {
            allUsers = Array.from(memoryUsers.values());
        }

        const buildCategoryList = (cat) => {
            return allUsers
                .map(u => {
                    let displayScore = 0;
                    let wins = u.wins || 0;
                    let played = u.played || 0;
                    let gamesObj = u.games || { word_chain: 0, caro: 0, king_vn: 0, eclipse: 0 };

                    if (timeframe === 'all') {
                        displayScore = cat === 'overall' ? (u.score || 0) : (gamesObj[cat] || 0);
                    } else {
                        const keyMap = { today: dayKey, week: weekKey, month: monthKey };
                        const periodKey = timeframe === 'today' ? 'daily' : (timeframe === 'week' ? 'weekly' : 'monthly');
                        const pData = u[periodKey];
                        if (pData && pData.key === keyMap[timeframe]) {
                            wins = pData.wins || 0;
                            played = pData.played || 0;
                            gamesObj = pData.games || gamesObj;
                            displayScore = cat === 'overall' ? (pData.score || 0) : (gamesObj[cat] || 0);
                        }
                    }

                    const onInfo = onlineUsers.get(u.userId);
                    const isOnline = Boolean(onInfo && io.sockets.sockets.has(onInfo.socketId));

                    return {
                        userId: u.userId,
                        name: u.nickname || 'Người lạ',
                        displayScore,
                        wins,
                        played,
                        streak: u.streak || 0,
                        games: gamesObj,
                        online: isOnline
                    };
                })
                .filter(item => item.displayScore > 0)
                .sort((a, b) => b.displayScore - a.displayScore);
        };

        const overallList = buildCategoryList('overall');
        const myIndex = overallList.findIndex(x => x.userId === reqUserId);
        const myRank = myIndex !== -1
            ? { rank: myIndex + 1, name: overallList[myIndex].name, score: overallList[myIndex].displayScore }
            : null;

        socket.emit('leaderboard_data', {
            timeframe,
            overall: overallList.slice(0, 10),
            word_chain: buildCategoryList('word_chain').slice(0, 10),
            caro: buildCategoryList('caro').slice(0, 10),
            king_vn: buildCategoryList('king_vn').slice(0, 10),
            eclipse: buildCategoryList('eclipse').slice(0, 10),
            myRank
        });
    });

    // ================= BẠN BÈ & LỜI MỜI TRỰC TIẾP =================
    socket.on('get_friends', async () => {
        if (!socket.myUserId) return;
        const me = await getOrCreateUser(socket.myUserId);
        if (!me || !me.friends) return socket.emit('friends_list_data', []);

        const result = [];
        for (const fid of me.friends) {
            const fUser = await getOrCreateUser(fid);
            if (!fUser) continue;
            const onInfo = onlineUsers.get(fid);
            const isOnline = Boolean(onInfo && io.sockets.sockets.has(onInfo.socketId));
            result.push({
                userId: fid,
                nickname: fUser.nickname || 'Bạn bè',
                badge: computeBadge(fUser.score || 0),
                online: isOnline
            });
        }
        socket.emit('friends_list_data', result);
    });

    socket.on('send_direct_invite', async (data) => {
        const { targetUserId, mode } = data || {};
        const target = onlineUsers.get(targetUserId);
        if (!target || !io.sockets.sockets.has(target.socketId)) {
            return socket.emit('toast_notice', '😴 Người chơi này hiện đang offline!');
        }
        const targetSocket = io.sockets.sockets.get(target.socketId);
        if (targetSocket.room) {
            return socket.emit('toast_notice', '⏳ Người này đang bận trong phòng khác!');
        }
        const me = await getOrCreateUser(socket.myUserId, socket.myNickname);
        targetSocket.emit('receive_direct_invite', {
            fromUserId: socket.myUserId,
            fromNickname: socket.myNickname || 'Người chơi',
            fromBadge: computeBadge(me?.score || 0),
            mode
        });
        socket.emit('toast_notice', `📨 Đã gửi lời mời tới ${target.nickname}!`);
    });

    socket.on('respond_direct_invite', async (data) => {
        const { fromUserId, mode, accepted } = data || {};
        const sender = onlineUsers.get(fromUserId);
        if (!sender || !io.sockets.sockets.has(sender.socketId)) return;
        const senderSocket = io.sockets.sockets.get(sender.socketId);

        if (!accepted) {
            return senderSocket.emit('toast_notice', `❌ ${socket.myNickname} đã từ chối lời mời.`);
        }
        if (senderSocket.room || socket.room) {
            return socket.emit('toast_notice', '⚠️ Một trong hai người đang ở trong phòng khác!');
        }

        const room = `direct_${fromUserId}#${socket.myUserId}_${Date.now()}`;
        senderSocket.join(room);
        socket.join(room);
        senderSocket.room = room;
        socket.room = room;
        roomLikes.set(room, new Set());

        const sUser = await getOrCreateUser(fromUserId);
        const rUser = await getOrCreateUser(socket.myUserId);

        if (mode === 'chat') {
            senderSocket.emit('matched', {
                partner: { nickname: socket.myNickname, gender: 'Bạn bè', school: 'Phòng riêng', badge: computeBadge(rUser?.score || 0) },
                message: '💞 Đã kết nối phòng trò chuyện riêng!'
            });
            socket.emit('matched', {
                partner: { nickname: sender.nickname, gender: 'Bạn bè', school: 'Phòng riêng', badge: computeBadge(sUser?.score || 0) },
                message: '💞 Đã kết nối phòng trò chuyện riêng!'
            });
        } else {
            senderSocket.emit('arena_matched', { partnerName: socket.myNickname, partnerBadge: computeBadge(rUser?.score || 0), gameType: mode });
            socket.emit('arena_matched', { partnerName: sender.nickname, partnerBadge: computeBadge(sUser?.score || 0), gameType: mode });
            if (mode === 'word_chain') startWordChain(room, senderSocket, socket, true, false);
            else if (mode === 'caro') startCaroGame(room, senderSocket, socket, true, false);
            else if (mode === 'king_vn') startKingVNGame(room, senderSocket, socket, true, false);
        }
    });

    // ================= CHAT CỘNG ĐỒNG =================
    socket.on('update_weekly_question', (data) => {
        const q = (data?.question || '').trim().slice(0, 200);
        if (!q) return;
        weeklyTopic = {
            question: q,
            updatedBy: (data?.nickname || 'Thành viên').trim().slice(0, 25),
            updatedAt: 'Vừa xong'
        };
        io.emit('weekly_question_updated', weeklyTopic);
    });

    socket.on('send_community_msg', async (data) => {
        const now = Date.now();
        if (now - socket.lastMsgTime < 600) return;
        socket.lastMsgTime = now;

        const text = (data?.text || '').trim().slice(0, 400);
        if (!text) return;
        const user = await getOrCreateUser(data?.userId || socket.myUserId, data?.nickname);
        const timeStr = new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(11, 16);

        const msgObj = {
            id: socket.id,
            nickname: (data?.nickname || 'Ẩn danh').trim().slice(0, 25),
            badge: computeBadge(user?.score || 0),
            text,
            time: timeStr
        };
        communityMessages.push(msgObj);
        if (communityMessages.length > 60) communityMessages.shift();
        io.emit('new_community_msg', msgObj);
    });

    // ================= GHÉP ĐÔI CHAT 1-1 =================
    socket.on('find_partner', async (data) => {
        const idx = waitingQueue.findIndex(s => s.id === socket.id);
        if (idx !== -1) waitingQueue.splice(idx, 1);

        const user = await getOrCreateUser(data?.userId || socket.myUserId, data?.nickname);
        socket.userData = {
            userId: data?.userId || socket.myUserId,
            nickname: (data?.nickname || 'Người lạ').trim().slice(0, 25),
            gender: data?.gender || 'Khác',
            school: data?.school || 'Ngẫu nhiên',
            badge: computeBadge(user?.score || 0)
        };

        let matchIdx = waitingQueue.findIndex(s => s.id !== socket.id && s.userData?.school === socket.userData.school);
        if (matchIdx === -1) {
            matchIdx = waitingQueue.findIndex(s => s.id !== socket.id && (s.userData?.school === 'Ngẫu nhiên' || socket.userData.school === 'Ngẫu nhiên'));
        }
        if (matchIdx === -1 && waitingQueue.length > 0) {
            matchIdx = waitingQueue.findIndex(s => s.id !== socket.id);
        }

        if (matchIdx !== -1) {
            const partnerSocket = waitingQueue.splice(matchIdx, 1)[0];
            const room = `chat_${socket.id}#${partnerSocket.id}`;
            socket.join(room);
            partnerSocket.join(room);
            socket.room = room;
            partnerSocket.room = room;
            roomLikes.set(room, new Set());

            socket.emit('matched', {
                partner: partnerSocket.userData,
                message: `🎉 Đã ghép đôi với ${partnerSocket.userData.nickname}! Hãy gửi lời chào nhé.`
            });
            partnerSocket.emit('matched', {
                partner: socket.userData,
                message: `🎉 Đã ghép đôi với ${socket.userData.nickname}! Hãy gửi lời chào nhé.`
            });
        } else {
            waitingQueue.push(socket);
            socket.emit('waiting', '🔍 Đang tìm người lạ hợp tần số với bạn...');
        }
    });

    socket.on('send_message', (rawText) => {
        const text = (rawText || '').trim().slice(0, 600);
        if (!text || !socket.room) return;

        const game = activeGames.get(socket.room);
        if (game && game.type === 'king_vn' && !game.isChallengeMode) {
            if (text.toUpperCase() === game.answer) {
                const pts = 25 * getNightMultiplier();
                updateUserPoints(socket.myUserId, socket.myNickname, 'king_vn', pts, true, true);
                io.to(socket.room).emit('king_vn_ended', {
                    reason: `👑 ${socket.myNickname} giải mã chính xác "${game.answer}" (+${pts}đ)!`,
                    isChallengeMode: false
                });
                clearRoomGame(socket.room);
                return;
            }
        }

        socket.to(socket.room).emit('receive_message', text);
    });

    socket.on('typing', (isTyping) => {
        if (socket.room) socket.to(socket.room).emit('partner_typing', Boolean(isTyping));
    });

    socket.on('draw_icebreaker', () => {
        if (!socket.room) return;
        const q = ICEBREAKERS[Math.floor(Math.random() * ICEBREAKERS.length)];
        io.to(socket.room).emit('icebreaker_card', { sender: socket.myNickname, question: q });
    });

    socket.on('toggle_heart', async () => {
        if (!socket.room) return;
        const likes = roomLikes.get(socket.room);
        if (!likes) return;

        if (likes.has(socket.id)) likes.delete(socket.id);
        else likes.add(socket.id);

        const roomSockets = await io.in(socket.room).fetchSockets();
        if (roomSockets.length < 2) return;

        const [s1, s2] = roomSockets;
        const mutual = likes.has(s1.id) && likes.has(s2.id);

        if (mutual && s1.myUserId && s2.myUserId) {
            const u1 = await getOrCreateUser(s1.myUserId);
            const u2 = await getOrCreateUser(s2.myUserId);
            if (u1 && !u1.friends.includes(s2.myUserId)) {
                u1.friends.push(s2.myUserId);
                if (MONGO_URI && mongoose.connection.readyState === 1) await u1.save();
            }
            if (u2 && !u2.friends.includes(s1.myUserId)) {
                u2.friends.push(s1.myUserId);
                if (MONGO_URI && mongoose.connection.readyState === 1) await u2.save();
            }
            io.to(socket.room).emit('heart_status', { mutual: true, liked: true });
            io.to(socket.room).emit('system_notice', '💞 Hai bạn đã trở thành Bạn Bè! Có thể mời nhau bất cứ lúc nào ở mục Bạn bè.');
        } else {
            s1.emit('heart_status', { mutual: false, liked: likes.has(s1.id) });
            s2.emit('heart_status', { mutual: false, liked: likes.has(s2.id) });
        }
    });

    socket.on('sync_room_music', (data) => {
        if (socket.room) {
            socket.to(socket.room).emit('partner_sync_music', {
                action: data.action,
                senderName: socket.myNickname || 'Người lạ'
            });
        }
    });

    // ================= ĐẤU TRƯỜNG & MINIGAMES =================
    socket.on('find_arena_match', async (data) => {
        const gameType = data?.gameType || 'word_chain';
        const queue = arenaQueues[gameType];
        if (!queue) return;

        const idx = queue.findIndex(s => s.id === socket.id);
        if (idx !== -1) queue.splice(idx, 1);

        const me = await getOrCreateUser(data?.userId || socket.myUserId, data?.nickname);
        const myBadge = computeBadge(me?.score || 0);

        if (queue.length > 0) {
            const oppSocket = queue.shift();
            if (oppSocket.botFallbackTimer) clearTimeout(oppSocket.botFallbackTimer);

            const room = `arena_${gameType}_${oppSocket.id}#${socket.id}`;
            oppSocket.join(room);
            socket.join(room);
            oppSocket.room = room;
            socket.room = room;

            const oppUser = await getOrCreateUser(oppSocket.myUserId);
            oppSocket.emit('arena_matched', { partnerName: socket.myNickname, partnerBadge: myBadge, gameType });
            socket.emit('arena_matched', { partnerName: oppSocket.myNickname, partnerBadge: computeBadge(oppUser?.score || 0), gameType });

            if (gameType === 'word_chain') startWordChain(room, oppSocket, socket, true, false);
            else if (gameType === 'caro') startCaroGame(room, oppSocket, socket, true, false);
            else if (gameType === 'king_vn') startKingVNGame(room, oppSocket, socket, true, false);
        } else {
            queue.push(socket);
            socket.emit('arena_waiting', '⏳ Đang tìm đối thủ... (Tự ghép Bot AI sau 8 giây nếu vắng người)');

            socket.botFallbackTimer = setTimeout(() => {
                const qIdx = queue.findIndex(s => s.id === socket.id);
                if (qIdx === -1) return;
                queue.splice(qIdx, 1);

                const room = `arena_bot_${gameType}_${socket.id}`;
                socket.join(room);
                socket.room = room;

                const botNames = {
                    word_chain: '🤖 Bot Từ Điển',
                    caro: '🤖 Bot Kỳ Thủ',
                    king_vn: '🤖 Bot Trạng Nguyên'
                };
                socket.emit('arena_matched', {
                    partnerName: botNames[gameType],
                    partnerBadge: '⚡ Trí Tuệ Nhân Tạo',
                    gameType
                });

                if (gameType === 'word_chain') startWordChain(room, socket, null, true, true);
                else if (gameType === 'caro') startCaroGame(room, socket, null, true, true);
                else if (gameType === 'king_vn') startKingVNGame(room, socket, null, true, true);
            }, 8000);
        }
    });

    socket.on('play_again_arena', async (gameType) => {
        if (!socket.room) return;
        const roomSockets = await io.in(socket.room).fetchSockets();
        io.to(socket.room).emit('arena_rematch_started', { starterName: socket.myNickname });

        if (roomSockets.length >= 2) {
            const [s1, s2] = roomSockets;
            if (gameType === 'word_chain') startWordChain(socket.room, s1, s2, true, false);
            else if (gameType === 'caro') startCaroGame(socket.room, s1, s2, true, false);
            else if (gameType === 'king_vn') startKingVNGame(socket.room, s1, s2, true, false);
        } else {
            if (gameType === 'word_chain') startWordChain(socket.room, socket, null, true, true);
            else if (gameType === 'caro') startCaroGame(socket.room, socket, null, true, true);
            else if (gameType === 'king_vn') startKingVNGame(socket.room, socket, null, true, true);
        }
    });

    socket.on('send_arena_chat', (rawText) => {
        const text = (rawText || '').trim().slice(0, 300);
        if (!text || !socket.room) return;
        io.to(socket.room).emit('receive_arena_chat', {
            senderId: socket.id,
            senderName: socket.myNickname || 'Người chơi',
            text
        });
    });

    socket.on('start_minigame', async (type) => {
        if (!socket.room) return;
        const roomSockets = await io.in(socket.room).fetchSockets();
        if (roomSockets.length < 2) return;
        const other = roomSockets.find(s => s.id !== socket.id) || roomSockets[1];

        if (type === 'word_chain') startWordChain(socket.room, socket, other, false, false);
        else if (type === 'caro') startCaroGame(socket.room, socket, other, false, false);
        else if (type === 'king_vn') startKingVNGame(socket.room, socket, other, false, false);
    });

    socket.on('stop_minigame', () => {
        if (!socket.room) return;
        const game = activeGames.get(socket.room);
        if (!game) return;
        io.to(socket.room).emit('minigame_force_ended', {
            reason: `🏳️ ${socket.myNickname} đã dừng ván đấu!`,
            isChallengeMode: game.isChallengeMode
        });
        clearRoomGame(socket.room);
    });

    socket.on('submit_word', async (rawWord) => {
        if (!socket.room) return;
        const game = activeGames.get(socket.room);
        if (!game || game.type !== 'word_chain' || game.turnId !== socket.id) return;

        const clean = (rawWord || '').trim().toLowerCase().replace(/\s+/g, ' ');
        const parts = clean.split(' ');
        if (parts.length !== 2) {
            return socket.emit('word_chain_error', 'Từ nối phải gồm đúng 2 tiếng!');
        }

        const expectedHead = game.currentWord.split(' ')[1];
        if (parts[0] !== expectedHead) {
            return io.to(socket.room).emit('word_chain_mistake', {
                playerName: socket.myNickname,
                word: clean,
                reason: `phải bắt đầu bằng "${expectedHead}"`,
                isChallengeMode: game.isChallengeMode
            });
        }
        if (game.usedWords.has(clean)) {
            return io.to(socket.room).emit('word_chain_mistake', {
                playerName: socket.myNickname,
                word: clean,
                reason: 'từ này đã dùng rồi',
                isChallengeMode: game.isChallengeMode
            });
        }
        if (!WORD_DICTIONARY.has(clean)) {
            return io.to(socket.room).emit('word_chain_mistake', {
                playerName: socket.myNickname,
                word: clean,
                reason: 'không có trong từ điển',
                isChallengeMode: game.isChallengeMode
            });
        }

        game.usedWords.add(clean);
        game.currentWord = clean;
        game.turnId = (socket.id === game.p1) ? game.p2 : game.p1;
        game.deadline = Date.now() + 15000;

        const pts = 2 * getNightMultiplier();
        await updateUserPoints(socket.myUserId, socket.myNickname, 'word_chain', pts, false, false);

        io.to(socket.room).emit('word_chain_update', {
            playerName: socket.myNickname,
            word: clean,
            pts,
            turnId: game.turnId,
            deadline: game.deadline,
            isChallengeMode: game.isChallengeMode
        });

        scheduleWordTurnTimeout(socket.room);
        if (game.isBot && game.turnId === 'BOT_WORD') {
            triggerBotWordMove(socket.room);
        }
    });

    socket.on('caro_move', async (index) => {
        if (!socket.room) return;
        const game = activeGames.get(socket.room);
        if (!game || game.type !== 'caro' || game.turnId !== socket.id) return;
        if (typeof index !== 'number' || index < 0 || index >= game.size * game.size || game.board[index] !== '') return;

        const sym = game.symbols[socket.id];
        game.board[index] = sym;

        if (checkCaroWin(game.board, game.size, index, sym)) {
            const pts = 20 * getNightMultiplier();
            await updateUserPoints(socket.myUserId, socket.myNickname, 'caro', pts, true, true);
            const loserId = socket.id === game.p1 ? game.p2 : game.p1;
            const loserSock = io.sockets.sockets.get(loserId);
            if (loserSock && loserSock.myUserId) {
                await updateUserPoints(loserSock.myUserId, loserSock.myNickname, 'caro', 0, false, true);
            }

            io.to(socket.room).emit('caro_update', { index, symbol: sym, turnId: '', isChallengeMode: game.isChallengeMode });
            io.to(socket.room).emit('caro_ended', {
                reason: `🏆 ${socket.myNickname} đã xếp đủ 5 quân ${sym} và chiến thắng (+${pts}đ)!`,
                isChallengeMode: game.isChallengeMode
            });
            clearRoomGame(socket.room);
            return;
        }

        game.turnId = (socket.id === game.p1) ? game.p2 : game.p1;
        game.deadline = Date.now() + 20000;

        io.to(socket.room).emit('caro_update', {
            index,
            symbol: sym,
            turnId: game.turnId,
            deadline: game.deadline,
            isChallengeMode: game.isChallengeMode
        });

        scheduleCaroTimeout(socket.room);
        if (game.isBot && game.turnId === 'BOT_CARO') {
            triggerBotCaroMove(socket.room);
        }
    });

    socket.on('submit_arena_kingvn', async (rawGuess) => {
        if (!socket.room) return;
        const game = activeGames.get(socket.room);
        if (!game || game.type !== 'king_vn') return;

        const guess = (rawGuess || '').trim().toUpperCase();
        if (guess === game.answer) {
            const pts = 25 * getNightMultiplier();
            await updateUserPoints(socket.myUserId, socket.myNickname, 'king_vn', pts, true, true);
            io.to(socket.room).emit('king_vn_ended', {
                reason: `👑 ${socket.myNickname} giải mã chính xác "${game.answer}" (+${pts}đ)!`,
                isChallengeMode: true
            });
            clearRoomGame(socket.room);
        } else {
            io.to(socket.room).emit('arena_kingvn_wrong', { playerName: socket.myNickname, guess });
        }
    });

    // ================= RỜI PHÒNG & NGẮT KẾT NỐI =================
    function handleLeaveRoom() {
        const wIdx = waitingQueue.findIndex(s => s.id === socket.id);
        if (wIdx !== -1) waitingQueue.splice(wIdx, 1);

        Object.values(arenaQueues).forEach(q => {
            const aIdx = q.findIndex(s => s.id === socket.id);
            if (aIdx !== -1) q.splice(aIdx, 1);
        });
        if (socket.botFallbackTimer) clearTimeout(socket.botFallbackTimer);

        if (socket.room) {
            const game = activeGames.get(socket.room);
            const isChallenge = game ? game.isChallengeMode : socket.room.startsWith('arena_');
            clearRoomGame(socket.room);

            socket.to(socket.room).emit('partner_disconnected', {
                message: '👋 Đối phương đã rời khỏi phòng.',
                isChallengeMode: isChallenge
            });
            socket.leave(socket.room);
            socket.room = null;
        }
    }

    socket.on('leave_chat', handleLeaveRoom);

    socket.on('disconnect', () => {
        handleLeaveRoom();
        if (socket.xdPrivateCode) {
            const roomObj = privateEclipseRooms.get(socket.xdPrivateCode);
            if (roomObj && roomObj.hostSocketId === socket.id) {
                io.to(`ec_priv_${socket.xdPrivateCode}`).emit('ec_room_closed', '🚪 Chủ phòng đã thoát, Đài Quan Sát riêng đóng lại.');
                privateEclipseRooms.delete(socket.xdPrivateCode);
            }
        }
        if (socket.myUserId) {
            const cur = onlineUsers.get(socket.myUserId);
            if (cur && cur.socketId === socket.id) onlineUsers.delete(socket.myUserId);
        }
        io.emit('online_count', io.engine.clientsCount);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 SonNamChill Server đang chạy tại cổng ${PORT}`);
});