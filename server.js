// .env подхватываем до первого обращения к process.env
require('./lib/env').loadEnv();

const express = require('express');
const session = require('express-session');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const path = require('path');
const { wrap, addColumnIfMissing, safe } = require('./lib/db-utils');
const { createSocial, notify, extractTags } = require('./lib/social');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Базовые заголовки безопасности. CSP намеренно не включаем: в разметке есть
// инлайн-стили и скрипты, строгая политика их сломает (см. DEPLOY.md).
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
    next();
});

// Изменяющие запросы к API принимаем только с телом JSON. Обычная HTML-форма
// отправляет urlencoded — так чужая страница не сможет дёрнуть API от имени
// залогиненного пользователя (дополнительно к cookie sameSite=lax).
app.use('/api', (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || !!req.headers['transfer-encoding'];
    if (!hasBody) return next();
    const type = String(req.headers['content-type'] || '');
    if (!type.includes('application/json')) {
        return res.status(415).json({ error: 'Ожидается Content-Type: application/json' });
    }
    next();
});

app.use(express.static('public'));
// За nginx/Caddy/Traefik нужно доверять заголовку X-Forwarded-Proto,
// иначе express-session не поймёт, что соединение по HTTPS.
app.set('trust proxy', 1);

app.use(session({
    secret: process.env.SESSION_SECRET || 'kablan-dev-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: {
        maxAge: 1000 * 60 * 60 * 24,
        sameSite: 'lax',
        // Включается переменной COOKIE_SECURE=1 на боевом HTTPS-домене.
        secure: process.env.COOKIE_SECURE === '1'
    }
}));

const DB_PATH = process.env.DB_PATH || './database.sqlite';
const db = new sqlite3.Database(DB_PATH);
const dbq = wrap(db);

// WAL ускоряет чтение при записи, busy_timeout спасает от ошибок блокировки.
// Для резервных копий используйте `npm run backup` (VACUUM INTO), а не копирование файла.
db.run('PRAGMA journal_mode = WAL');
db.run('PRAGMA busy_timeout = 5000');
db.run('PRAGMA foreign_keys = ON');

// Отмечаем активность пользователя для «кто сейчас онлайн».
// Пишем в базу не чаще раза в минуту на сессию, чтобы не грузить диск впустую.
app.use((req, res, next) => {
    const uid = req.session && req.session.userId;
    if (uid && (!req.session.seenAt || Date.now() - req.session.seenAt > 60000)) {
        req.session.seenAt = Date.now();
        db.run(`UPDATE users SET last_seen = datetime('now') WHERE id = ?`, [uid], () => {});
    }
    next();
});

// Хештеги поста сохраняем отдельной таблицей — так тренды считаются одним запросом.
function saveTags(postId, content) {
    db.run('DELETE FROM post_tags WHERE post_id = ?', [postId], () => {
        for (const tag of extractTags(content)) {
            db.run('INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)', [postId, tag], () => {});
        }
    });
}

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        fullname TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        avatar TEXT DEFAULT '/default-avatar.png',
        bio TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        media TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS likes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, post_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS follows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        follower_id INTEGER NOT NULL,
        followee_id INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(follower_id, followee_id),
        FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (followee_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS communities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT UNIQUE NOT NULL,
        description TEXT,
        avatar TEXT DEFAULT '/default-community.png',
        creator_id INTEGER NOT NULL,
        is_private BOOLEAN DEFAULT 0,
        password_hash TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS community_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        community_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        role TEXT DEFAULT 'member',
        joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(community_id, user_id),
        FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS community_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        community_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        media TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS community_post_likes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, post_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS community_post_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_user_id INTEGER NOT NULL,
        to_user_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        is_read BOOLEAN DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (from_user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (to_user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // --- Монетизация ---

    // Все платежи: Pro-подписка, рекламные пакеты, донаты. Суммы в копейках.
    db.run(`CREATE TABLE IF NOT EXISTS payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL,
        currency TEXT DEFAULT 'RUB',
        status TEXT DEFAULT 'pending',
        provider TEXT,
        provider_payment_id TEXT,
        idempotence_key TEXT UNIQUE,
        confirmation_url TEXT,
        description TEXT,
        meta TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        paid_at DATETIME,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // Рекламные кампании. Бюджет — в показах.
    db.run(`CREATE TABLE IF NOT EXISTS ads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        image TEXT,
        link TEXT,
        status TEXT DEFAULT 'active',
        impressions_budget INTEGER DEFAULT 0,
        impressions_served INTEGER DEFAULT 0,
        clicks INTEGER DEFAULT 0,
        payment_id INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        ends_at DATETIME,
        FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // Показы и клики: нужны для частотного ограничения и аналитики.
    db.run(`CREATE TABLE IF NOT EXISTS ad_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ad_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        slot TEXT DEFAULT 'feed',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    // Донаты авторам: fee — комиссия платформы, net — причитается автору.
    db.run(`CREATE TABLE IF NOT EXISTS tips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_user_id INTEGER NOT NULL,
        to_user_id INTEGER NOT NULL,
        post_id INTEGER,
        amount INTEGER NOT NULL,
        fee INTEGER NOT NULL,
        net INTEGER NOT NULL,
        payment_id INTEGER,
        status TEXT DEFAULT 'succeeded',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    // Реакции: один пользователь — одна реакция на пост.
    db.run(`CREATE TABLE IF NOT EXISTS post_reactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        emoji TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, post_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    // Уведомления о реакциях, комментариях, подписках и донатах.
    db.run(`CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        actor_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        post_id INTEGER,
        is_read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`);

    // Хештеги постов — источник трендов.
    db.run(`CREATE TABLE IF NOT EXISTS post_tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        post_id INTEGER NOT NULL,
        tag TEXT NOT NULL,
        UNIQUE(post_id, tag),
        FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE INDEX IF NOT EXISTS idx_ad_events_user ON ad_events (user_id, kind, created_at)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_post_tags_tag ON post_tags (tag)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_payments_user ON payments (user_id, status)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_tips_to ON tips (to_user_id, status)`);
});

// ==================== API ====================

// Простой лимитер для входа и регистрации: не больше 10 попыток за 5 минут
// с одного IP на конкретный эндпоинт. Храним в памяти — этого достаточно,
// чтобы перебор паролей перестал быть быстрым.
const authAttempts = new Map();
function rateLimitAuth(req, res, next) {
    const now = Date.now();
    const key = `${req.ip || 'unknown'}:${req.path}`;
    let entry = authAttempts.get(key);
    if (!entry || now > entry.reset) {
        entry = { count: 0, reset: now + 5 * 60 * 1000 };
    }
    entry.count += 1;
    authAttempts.set(key, entry);

    // Не даём карте расти бесконечно
    if (authAttempts.size > 5000) {
        for (const [k, v] of authAttempts) {
            if (now > v.reset) authAttempts.delete(k);
        }
    }

    if (entry.count > 10) {
        return res.status(429).json({ error: 'Слишком много попыток. Попробуйте через 5 минут.' });
    }
    next();
}

// Регистрация
app.post('/api/register', rateLimitAuth, async (req, res) => {
    const { username, fullname, email, password } = req.body;
    if (!username || !fullname || !email || !password) return res.status(400).json({ error: 'Все поля обязательны' });
    try {
        const hashed = await bcrypt.hash(password, 10);
        db.run('INSERT INTO users (username, fullname, email, password) VALUES (?, ?, ?, ?)',
            [username, fullname, email, hashed], function(err) {
                if (err) return res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Логин или email занят' : err.message });
                const newId = this.lastID;
                // Первый зарегистрированный пользователь становится владельцем
                // платформы — ему доступен отчёт по доходам.
                db.run(`UPDATE users SET is_admin = 1
                        WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 1)`,
                    [newId], () => res.json({ id: newId, message: 'OK' }));
            });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Логин
app.post('/api/login', rateLimitAuth, (req, res) => {
    const { login, password } = req.body;
    db.get('SELECT * FROM users WHERE username = ? OR email = ?', [login, login], async (err, user) => {
        if (err || !user) return res.status(401).json({ error: 'Неверные данные' });
        const ok = await bcrypt.compare(password, user.password);
        if (!ok) return res.status(401).json({ error: 'Неверные данные' });
        req.session.userId = user.id;
        req.session.username = user.username;
        res.json({ id: user.id, username: user.username, fullname: user.fullname, avatar: user.avatar });
    });
});

// Выход
app.post('/api/logout', (req, res) => { req.session.destroy(); res.json({ message: 'ok' }); });

// Текущий пользователь
app.get('/api/me', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    db.get(`SELECT id, username, fullname, email, avatar, bio, pro_until, is_admin,
                   (pro_until > datetime('now')) AS is_pro
            FROM users WHERE id = ?`, [req.session.userId], (err, user) => {
        if (err || !user) return res.status(401).json({ error: 'Not found' });
        const envAdmin = process.env.ADMIN_USERNAME;
        res.json({
            id: user.id, username: user.username, fullname: user.fullname,
            email: user.email, avatar: user.avatar, bio: user.bio,
            pro_until: user.pro_until,
            pro: { active: !!user.is_pro, until: user.pro_until },
            is_admin: !!user.is_admin || !!(envAdmin && user.username === envAdmin)
        });
    });
});

// Редактирование профиля
app.post('/api/profile/edit', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const { fullname, avatar, bio } = req.body;
    db.run('UPDATE users SET fullname = ?, avatar = ?, bio = ? WHERE id = ?', [fullname, avatar || '/default-avatar.png', bio || '', req.session.userId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'ok' });
    });
});

// Получить профиль пользователя по ID (для просмотра чужих)
app.get('/api/profile/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const id = req.params.id;
    db.get(`SELECT id, username, fullname, avatar, bio, created_at,
                   (pro_until > datetime('now')) AS is_pro
            FROM users WHERE id = ?`, [id], (err, user) => {
        if (err || !user) return res.status(404).json({ error: 'Not found' });
        db.get('SELECT COUNT(*) as cnt FROM follows WHERE followee_id = ?', [id], (err, fol) => {
            db.get('SELECT COUNT(*) as cnt FROM follows WHERE follower_id = ?', [id], (err, foll) => {
                db.get('SELECT COUNT(*) as cnt FROM posts WHERE user_id = ?', [id], (err, postsCnt) => {
                    res.json({
                        ...user,
                        followers: fol ? fol.cnt : 0,
                        following: foll ? foll.cnt : 0,
                        posts_count: postsCnt ? postsCnt.cnt : 0
                    });
                });
            });
        });
    });
});

// Лента постов
app.get('/api/posts', safe(async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const userId = req.session.userId;
    // Фильтр по хештегу: /api/posts?tag=самара
    const tag = String(req.query.tag || '').toLowerCase().replace(/[^\p{L}\p{N}_]/gu, '').slice(0, 30);

    const rows = await dbq.all(`
        SELECT p.*, u.username, u.fullname, u.avatar,
            (u.pro_until > datetime('now')) as author_is_pro,
            (u.last_seen > datetime('now', '-3 minutes')) as author_online,
            (SELECT COUNT(*) FROM post_reactions WHERE post_id = p.id) as likes_count,
            (SELECT COUNT(*) FROM comments WHERE post_id = p.id) as comments_count,
            (SELECT emoji FROM post_reactions WHERE post_id = p.id AND user_id = ?) as my_reaction
        FROM posts p
        JOIN users u ON p.user_id = u.id
        ${tag ? 'WHERE p.id IN (SELECT post_id FROM post_tags WHERE tag = ?)' : ''}
        ORDER BY CASE WHEN p.created_at > datetime('now', '-2 days')
                       AND u.pro_until > datetime('now') THEN 1 ELSE 0 END DESC,
                 p.created_at DESC
        LIMIT 60
    `, tag ? [userId, tag] : [userId]);

    const posts = await Promise.all(rows.map(async post => {
        const [comments, reactions, tags] = await Promise.all([
            dbq.all(`SELECT c.*, u.username, u.avatar, u.fullname
                     FROM comments c JOIN users u ON c.user_id = u.id
                     WHERE c.post_id = ? ORDER BY c.created_at DESC LIMIT 5`, [post.id]),
            dbq.all(`SELECT emoji, COUNT(*) AS count FROM post_reactions
                     WHERE post_id = ? GROUP BY emoji ORDER BY count DESC, emoji ASC`, [post.id]),
            dbq.all('SELECT tag FROM post_tags WHERE post_id = ?', [post.id])
        ]);
        return {
            ...post,
            liked_by_me: !!post.my_reaction,
            comments,
            reactions,
            tags: tags.map(t => t.tag)
        };
    }));
    res.json(posts);
}));

// Создать пост
app.post('/api/posts', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const { content, media } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Пустой пост' });
    db.run('INSERT INTO posts (user_id, content, media) VALUES (?, ?, ?)', [req.session.userId, content.trim(), media || null], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        saveTags(this.lastID, content);
        res.json({ id: this.lastID });
    });
});

// Редактировать пост
app.put('/api/posts/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    const { content, media } = req.body;
    db.get('SELECT user_id FROM posts WHERE id = ?', [postId], (err, post) => {
        if (err || !post) return res.status(404).json({ error: 'Пост не найден' });
        if (post.user_id !== req.session.userId) return res.status(403).json({ error: 'Не ваш пост' });
        db.run('UPDATE posts SET content = ?, media = ? WHERE id = ?', [content.trim(), media || null, postId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            saveTags(postId, content);
            res.json({ message: 'ok' });
        });
    });
});

// Удалить пост
app.delete('/api/posts/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    db.get('SELECT user_id FROM posts WHERE id = ?', [postId], (err, post) => {
        if (err || !post) return res.status(404).json({ error: 'Пост не найден' });
        if (post.user_id !== req.session.userId) return res.status(403).json({ error: 'Не ваш пост' });
        db.run('DELETE FROM posts WHERE id = ?', [postId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'ok' });
        });
    });
});

// Лайк поста
app.post('/api/posts/:id/like', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    db.get('SELECT id FROM likes WHERE user_id = ? AND post_id = ?', [req.session.userId, postId], (err, row) => {
        if (row) {
            db.run('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [req.session.userId, postId], err => {
                res.json({ liked: false });
            });
        } else {
            db.run('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [req.session.userId, postId], err => {
                res.json({ liked: true });
            });
        }
    });
});

// Комментарий
app.post('/api/posts/:id/comment', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Пустой комментарий' });
    db.run('INSERT INTO comments (user_id, post_id, content) VALUES (?, ?, ?)', [req.session.userId, postId, content.trim()], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        db.get('SELECT user_id FROM posts WHERE id = ?', [postId], (e, row) => {
            if (row) notify(db, { userId: row.user_id, actorId: req.session.userId, kind: 'comment', postId });
        });
        db.get(`SELECT c.*, u.username, u.avatar, u.fullname
                FROM comments c JOIN users u ON c.user_id = u.id WHERE c.id = ?`, [this.lastID], (err, comment) => {
            res.json(comment || { id: this.lastID });
        });
    });
});

// Поиск пользователей (друзей)
app.get('/api/users/search', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const q = req.query.q || '';
    db.all(`SELECT id, username, fullname, avatar FROM users
            WHERE id != ? AND (username LIKE ? OR fullname LIKE ?) LIMIT 20`,
        [req.session.userId, `%${q}%`, `%${q}%`], (err, users) => {
            if (err) return res.status(500).json({ error: err.message });
            const promises = users.map(u => {
                return new Promise(resolve => {
                    db.get('SELECT id FROM follows WHERE follower_id = ? AND followee_id = ?', [req.session.userId, u.id], (err, row) => {
                        u.is_following = !!row;
                        resolve();
                    });
                });
            });
            Promise.all(promises).then(() => res.json(users));
        });
});

// Подписаться/отписаться
app.post('/api/users/:id/follow', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const followee = req.params.id;
    if (followee == req.session.userId) return res.status(400).json({ error: 'Нельзя на себя' });
    db.get('SELECT id FROM follows WHERE follower_id = ? AND followee_id = ?', [req.session.userId, followee], (err, row) => {
        if (row) {
            db.run('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?', [req.session.userId, followee], err => {
                res.json({ following: false });
            });
        } else {
            db.run('INSERT INTO follows (follower_id, followee_id) VALUES (?, ?)', [req.session.userId, followee], err => {
                notify(db, { userId: followee, actorId: req.session.userId, kind: 'follow' });
                res.json({ following: true });
            });
        }
    });
});

// ----- Сообщества (кратко, основные эндпоинты) -----
app.post('/api/communities', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const { name, description, is_private, password } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Название обязательно' });
    let passwordHash = null;
    if (is_private && password) passwordHash = await bcrypt.hash(password, 10);
    db.run('INSERT INTO communities (name, description, creator_id, is_private, password_hash) VALUES (?, ?, ?, ?, ?)',
        [name.trim(), description || '', req.session.userId, is_private ? 1 : 0, passwordHash], function(err) {
            if (err) return res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Такое имя уже есть' : err.message });
            const commId = this.lastID;
            db.run('INSERT INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)', [commId, req.session.userId, 'admin'], err => {
                res.json({ id: commId, message: 'Создано' });
            });
        });
});

app.get('/api/communities', (req, res) => {
    const search = req.query.q || '';
    db.all(`SELECT c.*, (SELECT COUNT(*) FROM community_members WHERE community_id = c.id) as members_count
            FROM communities c WHERE c.name LIKE ? OR c.description LIKE ? ORDER BY c.created_at DESC`,
        [`%${search}%`, `%${search}%`], (err, communities) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!req.session.userId) return res.json(communities.map(c => ({ ...c, is_member: false })));
            const promises = communities.map(c => {
                return new Promise(resolve => {
                    db.get('SELECT id FROM community_members WHERE community_id = ? AND user_id = ?', [c.id, req.session.userId], (err, row) => {
                        c.is_member = !!row;
                        resolve();
                    });
                });
            });
            Promise.all(promises).then(() => res.json(communities));
        });
});

app.get('/api/communities/:id', (req, res) => {
    const commId = req.params.id;
    db.get('SELECT * FROM communities WHERE id = ?', [commId], (err, community) => {
        if (err || !community) return res.status(404).json({ error: 'Не найдено' });
        const userId = req.session.userId || 0;
        db.get('SELECT id FROM community_members WHERE community_id = ? AND user_id = ?', [commId, userId], (err, member) => {
            const isMember = !!member;
            if (community.is_private && !isMember) {
                return res.json({ community: { ...community, is_member: false }, posts: [], needPassword: true });
            }
            db.all(`
                SELECT cp.*, u.username, u.fullname, u.avatar,
                    (SELECT COUNT(*) FROM community_post_likes WHERE post_id = cp.id) as likes_count,
                    EXISTS(SELECT 1 FROM community_post_likes WHERE post_id = cp.id AND user_id = ?) as liked_by_me
                FROM community_posts cp
                JOIN users u ON cp.user_id = u.id
                WHERE cp.community_id = ?
                ORDER BY cp.created_at DESC
            `, [userId, commId], (err, posts) => {
                const promises = posts.map(post => {
                    return new Promise(resolve => {
                        db.all(`SELECT c.*, u.username, u.avatar FROM community_post_comments c 
                                JOIN users u ON c.user_id = u.id WHERE c.post_id = ? ORDER BY c.created_at DESC LIMIT 5`, [post.id], (err, comments) => {
                            post.comments = comments || [];
                            resolve();
                        });
                    });
                });
                Promise.all(promises).then(() => {
                    res.json({ community: { ...community, is_member: isMember }, posts });
                });
            });
        });
    });
});

app.post('/api/communities/:id/join', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const commId = req.params.id;
    db.get('SELECT is_private FROM communities WHERE id = ?', [commId], (err, comm) => {
        if (err || !comm) return res.status(404).json({ error: 'Сообщество не найдено' });
        if (comm.is_private) return res.status(400).json({ error: 'Закрытое сообщество, нужен пароль' });
        db.run('INSERT OR IGNORE INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)', [commId, req.session.userId, 'member'], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ joined: true });
        });
    });
});

app.post('/api/communities/:id/join-with-password', async (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const commId = req.params.id;
    const { password } = req.body;
    if (!password) return res.status(400).json({ error: 'Требуется пароль' });
    db.get('SELECT is_private, password_hash FROM communities WHERE id = ?', [commId], async (err, comm) => {
        if (err || !comm) return res.status(404).json({ error: 'Сообщество не найдено' });
        if (!comm.is_private) return res.status(400).json({ error: 'Сообщество открытое' });
        const match = await bcrypt.compare(password, comm.password_hash);
        if (!match) return res.status(403).json({ error: 'Неверный пароль' });
        db.run('INSERT OR IGNORE INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)', [commId, req.session.userId, 'member'], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ joined: true });
        });
    });
});

app.delete('/api/communities/:id/join', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const commId = req.params.id;
    db.run('DELETE FROM community_members WHERE community_id = ? AND user_id = ?', [commId, req.session.userId], function(err) {
        res.json({ left: true });
    });
});

app.post('/api/communities/:id/posts', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const commId = req.params.id;
    const { content, media } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Пустой пост' });
    db.get('SELECT id FROM community_members WHERE community_id = ? AND user_id = ?', [commId, req.session.userId], (err, member) => {
        if (!member) return res.status(403).json({ error: 'Вы не участник' });
        db.run('INSERT INTO community_posts (community_id, user_id, content, media) VALUES (?, ?, ?, ?)', [commId, req.session.userId, content.trim(), media || null], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ id: this.lastID });
        });
    });
});

app.post('/api/community-posts/:id/like', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    db.get('SELECT id FROM community_post_likes WHERE user_id = ? AND post_id = ?', [req.session.userId, postId], (err, row) => {
        if (row) {
            db.run('DELETE FROM community_post_likes WHERE user_id = ? AND post_id = ?', [req.session.userId, postId], err => {
                res.json({ liked: false });
            });
        } else {
            db.run('INSERT INTO community_post_likes (user_id, post_id) VALUES (?, ?)', [req.session.userId, postId], err => {
                res.json({ liked: true });
            });
        }
    });
});

app.get('/api/community-posts/:id/comments', (req, res) => {
    const postId = req.params.id;
    db.all(`SELECT c.*, u.username, u.avatar, u.fullname FROM community_post_comments c 
            JOIN users u ON c.user_id = u.id WHERE c.post_id = ? ORDER BY c.created_at ASC`, [postId], (err, comments) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(comments);
    });
});

app.post('/api/community-posts/:id/comment', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Пустой комментарий' });
    db.run('INSERT INTO community_post_comments (user_id, post_id, content) VALUES (?, ?, ?)', [req.session.userId, postId, content.trim()], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        db.get(`SELECT c.*, u.username, u.avatar, u.fullname FROM community_post_comments c 
                JOIN users u ON c.user_id = u.id WHERE c.id = ?`, [this.lastID], (err, comment) => {
            res.json(comment || { id: this.lastID });
        });
    });
});

app.put('/api/community-posts/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    const { content, media } = req.body;
    db.get('SELECT user_id FROM community_posts WHERE id = ?', [postId], (err, post) => {
        if (err || !post) return res.status(404).json({ error: 'Пост не найден' });
        if (post.user_id !== req.session.userId) return res.status(403).json({ error: 'Не ваш пост' });
        db.run('UPDATE community_posts SET content = ?, media = ? WHERE id = ?', [content.trim(), media || null, postId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'ok' });
        });
    });
});

app.delete('/api/community-posts/:id', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const postId = req.params.id;
    db.get('SELECT user_id FROM community_posts WHERE id = ?', [postId], (err, post) => {
        if (err || !post) return res.status(404).json({ error: 'Пост не найден' });
        if (post.user_id !== req.session.userId) return res.status(403).json({ error: 'Не ваш пост' });
        db.run('DELETE FROM community_posts WHERE id = ?', [postId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'ok' });
        });
    });
});

app.post('/api/communities/:id/avatar', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const commId = req.params.id;
    const { avatar } = req.body;
    db.get('SELECT creator_id FROM communities WHERE id = ?', [commId], (err, comm) => {
        if (err || !comm) return res.status(404).json({ error: 'Сообщество не найдено' });
        if (comm.creator_id !== req.session.userId) return res.status(403).json({ error: 'Только создатель' });
        db.run('UPDATE communities SET avatar = ? WHERE id = ?', [avatar, commId], function(err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'Аватар обновлён' });
        });
    });
});

app.get('/api/quick/communities', (req, res) => {
    const userId = req.session.userId || 0;
    db.all(`SELECT id, name, avatar FROM communities WHERE is_private = 0 OR id IN (SELECT community_id FROM community_members WHERE user_id = ?) LIMIT 10`, [userId], (err, communities) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(communities);
    });
});

app.get('/api/trending', (req, res) => {
    const weekAgo = new Date(Date.now() - 7*24*60*60*1000).toISOString();
    db.all(`
        SELECT p.id, p.content, p.created_at, u.fullname, u.username,
               (SELECT COUNT(*) FROM likes WHERE post_id = p.id) as likes_count
        FROM posts p
        JOIN users u ON p.user_id = u.id
        WHERE p.created_at > ?
        ORDER BY likes_count DESC LIMIT 10
    `, [weekAgo], (err, posts) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(posts);
    });
});

// Личные сообщения
app.post('/api/messages', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const { to_user_id, content } = req.body;
    if (!to_user_id || !content || !content.trim()) return res.status(400).json({ error: 'Неверные данные' });
    db.run('INSERT INTO messages (from_user_id, to_user_id, content) VALUES (?, ?, ?)', [req.session.userId, to_user_id, content.trim()], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        db.get(`SELECT m.*, u.username, u.fullname, u.avatar
                FROM messages m JOIN users u ON m.from_user_id = u.id
                WHERE m.id = ?`, [this.lastID], (err, msg) => {
            res.json(msg || { id: this.lastID });
        });
    });
});

app.get('/api/messages/dialogs', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const uid = req.session.userId;
    db.all(`
        SELECT DISTINCT u.id, u.username, u.fullname, u.avatar,
            (SELECT content FROM messages WHERE (from_user_id = ? AND to_user_id = u.id) OR (from_user_id = u.id AND to_user_id = ?)
             ORDER BY created_at DESC LIMIT 1) as last_message,
            (SELECT created_at FROM messages WHERE (from_user_id = ? AND to_user_id = u.id) OR (from_user_id = u.id AND to_user_id = ?)
             ORDER BY created_at DESC LIMIT 1) as last_message_time,
            (SELECT COUNT(*) FROM messages WHERE to_user_id = ? AND from_user_id = u.id AND is_read = 0) as unread
        FROM messages m
        JOIN users u ON (m.from_user_id = ? AND m.to_user_id = u.id) OR (m.to_user_id = ? AND m.from_user_id = u.id)
        WHERE m.from_user_id = ? OR m.to_user_id = ?
        GROUP BY u.id
        ORDER BY last_message_time DESC
    `, [uid, uid, uid, uid, uid, uid, uid, uid, uid], (err, dialogs) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(dialogs);
    });
});

app.get('/api/messages/:userId', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Unauthorized' });
    const other = req.params.userId;
    const me = req.session.userId;
    db.run('UPDATE messages SET is_read = 1 WHERE from_user_id = ? AND to_user_id = ?', [other, me]);
    db.all(`
        SELECT m.*, u_from.username as from_username, u_from.fullname as from_fullname, u_from.avatar as from_avatar,
               u_to.username as to_username
        FROM messages m
        JOIN users u_from ON m.from_user_id = u_from.id
        JOIN users u_to ON m.to_user_id = u_to.id
        WHERE (m.from_user_id = ? AND m.to_user_id = ?) OR (m.from_user_id = ? AND m.to_user_id = ?)
        ORDER BY m.created_at ASC
    `, [me, other, other, me], (err, messages) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(messages);
    });
});

// Проверка живости: нужна хостингу для healthcheck и мониторингу.
app.get('/api/health', (req, res) => {
    db.get('SELECT 1 AS ok', err => {
        if (err) return res.status(503).json({ status: 'error', db: false });
        res.json({
            status: 'ok',
            db: true,
            uptime: Math.round(process.uptime()),
            payments: process.env.PAYMENTS_PROVIDER || 'mock'
        });
    });
});

// ==================== Монетизация ====================

const { createBilling } = require('./lib/billing');
const { createMonetization } = require('./lib/monetization');

createSocial({ app, db, dbq, safe });

// Владелец платформы: первый зарегистрированный пользователь (флаг is_admin)
// либо логин из переменной окружения ADMIN_USERNAME.
async function isAdmin(req) {
    if (!req.session.userId) return false;
    const user = await dbq.get('SELECT username, is_admin FROM users WHERE id = ?', [req.session.userId]);
    if (!user) return false;
    if (user.is_admin) return true;
    const envAdmin = process.env.ADMIN_USERNAME;
    return !!(envAdmin && user.username === envAdmin);
}

const billing = createBilling({ app, db, dbq, safe, isAdmin });
createMonetization({ app, db, dbq, billing, isAdmin });

// Миграции для уже существующих баз: добавляем колонки, если их нет.
async function migrate() {
    await addColumnIfMissing(dbq, 'users', 'pro_until', 'TEXT');
    await addColumnIfMissing(dbq, 'users', 'is_admin', 'INTEGER DEFAULT 0');
    // Слоты рекламы появились позже: лента и правая панель считаются отдельно.
    await addColumnIfMissing(dbq, 'ad_events', 'slot', `TEXT DEFAULT 'feed'`);
    // Онлайн-статус пользователя.
    await addColumnIfMissing(dbq, 'users', 'last_seen', 'TEXT');

    // Старые лайки переносим в реакции как ❤️, чтобы ничего не потерялось.
    await dbq.run(`
        INSERT OR IGNORE INTO post_reactions (user_id, post_id, emoji)
        SELECT user_id, post_id, '❤️' FROM likes
    `);

    // Хештеги для постов, созданных до появления трендов.
    const untagged = await dbq.all(`
        SELECT p.id, p.content FROM posts p
        WHERE NOT EXISTS (SELECT 1 FROM post_tags t WHERE t.post_id = p.id)
          AND p.content LIKE '%#%'
    `);
    for (const post of untagged) {
        for (const tag of extractTags(post.content)) {
            await dbq.run('INSERT OR IGNORE INTO post_tags (post_id, tag) VALUES (?, ?)', [post.id, tag]);
        }
    }
    await dbq.run(`CREATE INDEX IF NOT EXISTS idx_ad_events_slot ON ad_events (user_id, slot, kind, created_at)`);
    await dbq.run(`
        UPDATE users SET is_admin = 1
        WHERE id = (SELECT MIN(id) FROM users)
          AND NOT EXISTS (SELECT 1 FROM users WHERE is_admin = 1)
    `);
}

migrate()
    .then(() => {
        app.listen(PORT, '0.0.0.0', () => {
            console.log(`Сервер запущен на порту ${PORT} (база: ${DB_PATH})`);
            if (!process.env.SESSION_SECRET) {
                console.warn('[warn] SESSION_SECRET не задан — перед публикацией задайте свой секрет');
            }
        });
    })
    .catch(err => {
        console.error('Ошибка миграции:', err);
        process.exit(1);
    });