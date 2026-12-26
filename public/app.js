// Глобальные переменные
let currentUser = null;
let currentCommunityId = null;
let currentChatUserId = null;
let allCommunities = [];
let currentPostMedia = null;
let currentCommunityPostMedia = null;

// DOM элементы
const authPanel = document.getElementById('authPanel');
const mainApp = document.getElementById('mainApp');
const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const loginError = document.getElementById('loginError');
const regError = document.getElementById('regError');
const logoutBtn = document.getElementById('logoutBtn');
const postContent = document.getElementById('postContent');
const publishPostBtn = document.getElementById('publishPostBtn');
const postsList = document.getElementById('postsList');
const profileNameSpan = document.getElementById('profileName');
const profileUsernameSpan = document.getElementById('profileUsername');
const profileAvatar = document.getElementById('profileAvatar');
const userFullname = document.getElementById('userFullname');
const userAvatarSmall = document.getElementById('userAvatarSmall');
const postsCountSpan = document.getElementById('postsCount');
const followersCountSpan = document.getElementById('followersCount');
const followingCountSpan = document.getElementById('followingCount');
const searchUserInput = document.getElementById('searchUser');
const searchResultsDiv = document.getElementById('searchResults');
const communitiesContainer = document.getElementById('communitiesContainer');
const createCommunityBtn = document.getElementById('createCommunityBtn');
const communityName = document.getElementById('communityName');
const communityDesc = document.getElementById('communityDesc');
const communityPrivate = document.getElementById('communityPrivate');
const communityPassword = document.getElementById('communityPassword');
const dialogsListEl = document.getElementById('dialogsList');
const chatMessagesDiv = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const messageInput = document.getElementById('messageInput');
const sendMessageBtn = document.getElementById('sendMessageBtn');
const editProfileBtn = document.getElementById('editProfileBtn');
const editProfileModal = document.getElementById('editProfileModal');
const closeModal = document.querySelector('.close');
const avatarUpload = document.getElementById('avatarUpload');
const previewAvatar = document.getElementById('previewAvatar');
const editFullname = document.getElementById('editFullname');
const editBio = document.getElementById('editBio');
const saveProfileBtn = document.getElementById('saveProfileBtn');
const quickDialogsDiv = document.getElementById('quickDialogs');
const quickCommunitiesDiv = document.getElementById('quickCommunities');
const trendingPostsDiv = document.getElementById('trendingPosts');
const selectedCommunityView = document.getElementById('selectedCommunityView');
const communityPostsList = document.getElementById('communityPostsList');
const communityPostContent = document.getElementById('communityPostContent');
const publishCommunityPostBtn = document.getElementById('publishCommunityPostBtn');
const backToCommunitiesBtn = document.getElementById('backToCommunitiesBtn');
const themeToggle = document.getElementById('themeToggle');
const communitySearchInput = document.getElementById('communitySearch');
const attachMediaBtn = document.getElementById('attachMediaBtn');
const postMediaInput = document.getElementById('postMedia');
const mediaPreview = document.getElementById('mediaPreview');
const attachCommunityMediaBtn = document.getElementById('attachCommunityMediaBtn');
const communityMediaInput = document.getElementById('communityMedia');
const communityMediaPreview = document.getElementById('communityMediaPreview');

// --- Вспомогательные функции ---
function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/[&<>]/g, m => m === '&' ? '&amp;' : (m === '<' ? '&lt;' : '&gt;'));
}

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// --- Тёмная тема ---
const loadTheme = () => {
    const saved = localStorage.getItem('theme');
    if (saved === 'dark') {
        document.body.classList.add('dark');
        themeToggle.innerHTML = '<i class="fas fa-sun"></i>';
    } else {
        document.body.classList.remove('dark');
        themeToggle.innerHTML = '<i class="fas fa-moon"></i>';
    }
};
if (themeToggle) {
    themeToggle.addEventListener('click', () => {
        if (document.body.classList.contains('dark')) {
            document.body.classList.remove('dark');
            localStorage.setItem('theme', 'light');
            themeToggle.innerHTML = '<i class="fas fa-moon"></i>';
        } else {
            document.body.classList.add('dark');
            localStorage.setItem('theme', 'dark');
            themeToggle.innerHTML = '<i class="fas fa-sun"></i>';
        }
    });
    loadTheme();
}

// --- Показ/скрытие пароля для сообщества ---
if (communityPrivate && communityPassword) {
    communityPrivate.addEventListener('change', () => {
        communityPassword.style.display = communityPrivate.checked ? 'block' : 'none';
    });
}

// --- Вкладки ---
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('feedView').style.display = tab === 'feed' ? 'block' : 'none';
        document.getElementById('communitiesView').style.display = tab === 'communities' ? 'block' : 'none';
        document.getElementById('messagesView').style.display = tab === 'messages' ? 'block' : 'none';
        document.getElementById('moneyView').style.display = tab === 'money' ? 'block' : 'none';
        if (tab === 'communities') { loadCommunities(); selectedCommunityView.style.display = 'none'; }
        if (tab === 'messages') loadDialogs();
        if (tab === 'money' && window.KablanMoney) window.KablanMoney.load();
    });
});

// --- Регистрация / Логин ---
document.getElementById('loginTab')?.addEventListener('click', () => {
    loginForm.style.display = 'block';
    registerForm.style.display = 'none';
});
document.getElementById('registerTab')?.addEventListener('click', () => {
    loginForm.style.display = 'none';
    registerForm.style.display = 'block';
});

registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fullname = document.getElementById('regFullname').value;
    const username = document.getElementById('regUsername').value;
    const email = document.getElementById('regEmail').value;
    const password = document.getElementById('regPassword').value;
    try {
        const res = await fetch('/api/register', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fullname, username, email, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        alert('Регистрация успешна! Войдите.');
        document.getElementById('loginTab').click();
        registerForm.reset();
    } catch (err) { regError.innerText = err.message; }
});

loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const login = document.getElementById('loginUsername').value;
    const password = document.getElementById('loginPassword').value;
    try {
        const res = await fetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ login, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        currentUser = data;
        await loadApp();
    } catch (err) { loginError.innerText = err.message; }
});

logoutBtn.addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    authPanel.style.display = 'flex';
    mainApp.style.display = 'none';
    currentUser = null;
});

// --- Загрузка приложения ---
async function loadApp() {
    const meRes = await fetch('/api/me');
    if (!meRes.ok) throw new Error('Сессия истекла');
    currentUser = await meRes.json();
    authPanel.style.display = 'none';
    mainApp.style.display = 'block';
    userFullname.innerText = currentUser.fullname;
    userAvatarSmall.src = currentUser.avatar || '/default-avatar.png';
    await loadProfile(currentUser.id);
    await loadFeed();
    await loadSearchResults('');
    await loadQuickDialogs();
    await loadQuickCommunities();
    await loadTrending();
    if (window.KablanMoney) await window.KablanMoney.init();
    renderTagFilter();
    await Promise.all([loadPresence(), loadTrends(), loadAchievements(), refreshNotifications()]);
    // Лёгкий опрос: онлайн и тренды — раз в 30 секунд, уведомления — раз в 25.
    setInterval(() => { loadPresence(); loadTrends(); }, 30000);
    setInterval(refreshNotifications, 25000);
    document.querySelector('.tab-btn[data-tab="feed"]').click();
}

// --- Профиль и редактор ---
async function loadProfile(userId) {
    const res = await fetch(`/api/profile/${userId}`);
    const profile = await res.json();
    profileNameSpan.innerText = profile.fullname;
    profileUsernameSpan.innerText = profile.username;
    profileAvatar.src = profile.avatar || '/default-avatar.png';
    postsCountSpan.innerText = profile.posts_count;
    followersCountSpan.innerText = profile.followers;
    followingCountSpan.innerText = profile.following;
}

editProfileBtn.addEventListener('click', () => {
    editFullname.value = currentUser.fullname;
    editBio.value = currentUser.bio || '';
    previewAvatar.src = currentUser.avatar || '/default-avatar.png';
    editProfileModal.style.display = 'flex';
});
closeModal.addEventListener('click', () => editProfileModal.style.display = 'none');
window.addEventListener('click', (e) => { if (e.target === editProfileModal) editProfileModal.style.display = 'none'; });

avatarUpload.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        const reader = new FileReader();
        reader.onload = (ev) => { previewAvatar.src = ev.target.result; };
        reader.readAsDataURL(file);
    }
});
saveProfileBtn.addEventListener('click', async () => {
    let avatar = currentUser.avatar;
    if (avatarUpload.files.length) avatar = previewAvatar.src;
    const fullname = editFullname.value;
    const bio = editBio.value;
    const res = await fetch('/api/profile/edit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullname, avatar, bio })
    });
    if (res.ok) {
        alert('Профиль обновлён');
        currentUser.fullname = fullname;
        currentUser.avatar = avatar;
        currentUser.bio = bio;
        userFullname.innerText = fullname;
        userAvatarSmall.src = avatar;
        await loadProfile(currentUser.id);
        editProfileModal.style.display = 'none';
    } else alert('Ошибка');
});

// --- Медиа для постов ---
if (attachMediaBtn && postMediaInput) {
    attachMediaBtn.addEventListener('click', () => postMediaInput.click());
    postMediaInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (file) {
            const base64 = await fileToBase64(file);
            currentPostMedia = base64;
            if (file.type.startsWith('image/')) {
                mediaPreview.innerHTML = `<img src="${base64}" style="max-width:100%; max-height:200px; border-radius:12px;">`;
            } else if (file.type.startsWith('video/')) {
                mediaPreview.innerHTML = `<video src="${base64}" controls style="max-width:100%; max-height:200px; border-radius:12px;"></video>`;
            }
        }
    });
}

// --- Лента постов ---
let currentTag = null;
const REACTION_EMOJIS = ['❤️', '🔥', '😂', '😮', '👏', '💡'];

// SQLite отдаёт время в UTC без суффикса — приводим к корректному формату
// и показываем по-человечески: «5 мин назад», «2 дн назад».
function formatDate(value) {
    if (!value) return '';
    const raw = String(value);
    const iso = raw.replace(' ', 'T') + (raw.includes('Z') ? '' : 'Z');
    const date = new Date(iso);
    if (isNaN(date.getTime())) return raw;
    const diff = Math.floor((Date.now() - date.getTime()) / 1000);
    if (diff < 60) return 'только что';
    if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} ч назад`;
    if (diff < 604800) return `${Math.floor(diff / 86400)} дн назад`;
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

// Лёгкое форматирование: **жирный**, *курсив*, `код`, ссылки и #хештеги.
// Сначала экранируем HTML, только потом добавляем разметку — XSS не проскочит.
function renderContent(text) {
    let html = escapeHtml(text || '');
    html = html.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
    html = html.replace(/(https?:\/\/[^\s<]+)/g,
        '<a class="content-link" href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    html = html.replace(/#([\p{L}\p{N}_]{2,30})/gu,
        (m, tag) => `<span class="tag-chip" data-tag="${tag.toLowerCase()}">#${tag}</span>`);
    return html;
}

// Содержимое панели реакций: чипы уже поставленных реакций + кнопка «добавить».
function reactionBarInner(post) {
    const mine = post.my_reaction || null;
    const chips = (post.reactions || []).map(r => `
        <button class="reaction-chip ${r.emoji === mine ? 'active' : ''}"
                data-post="${post.id}" data-emoji="${r.emoji}">
            <span class="emoji">${r.emoji}</span><span>${r.count}</span>
        </button>`).join('');
    return `${chips}
        <button class="reaction-add" data-post="${post.id}" title="Добавить реакцию">
            <i class="fas fa-plus"></i>
        </button>`;
}

// Скелетоны, пока лента грузится — вместо пустого экрана.
function skeletonFeed() {
    postsList.innerHTML = Array.from({ length: 3 }).map(() => `
        <div class="card skeleton-card">
            <div class="skeleton-row">
                <div class="skeleton skeleton-avatar"></div>
                <div style="flex:1">
                    <div class="skeleton skeleton-line w40"></div>
                    <div class="skeleton skeleton-line w70" style="height:8px"></div>
                </div>
            </div>
            <div class="skeleton skeleton-line" style="margin-top:16px"></div>
            <div class="skeleton skeleton-line w70"></div>
        </div>`).join('');
}

async function loadFeed() {
    if (!postsList.children.length) skeletonFeed();
    const url = currentTag ? `/api/posts?tag=${encodeURIComponent(currentTag)}` : '/api/posts';
    const res = await fetch(url);
    const posts = await res.json();
    postsList.innerHTML = '';

    if (!Array.isArray(posts) || !posts.length) {
        postsList.innerHTML = `<div class="card empty-state">
            <span class="emoji">🌱</span>
            ${currentTag ? `По хештегу #${escapeHtml(currentTag)} пока пусто.` : 'Постов пока нет — напишите первый.'}
        </div>`;
        if (window.KablanMoney) window.KablanMoney.insertFeedAd(postsList);
        return;
    }

    for (const post of posts) {
        const postDiv = document.createElement('div');
        postDiv.className = 'card post-card';
        const isAuthor = post.user_id === currentUser.id;
        let mediaHtml = '';
        if (post.media) {
            if (post.media.startsWith('data:image')) {
                mediaHtml = `<div class="post-media"><img src="${post.media}" alt=""></div>`;
            } else if (post.media.startsWith('data:video')) {
                mediaHtml = `<div class="post-media"><video src="${post.media}" controls></video></div>`;
            }
        }
        postDiv.innerHTML = `
            <div class="post-header">
                <span class="avatar-wrap">
                    <img class="post-avatar" src="${post.avatar || '/default-avatar.png'}">
                    ${post.author_online ? '<span class="avatar-dot" title="Сейчас онлайн"></span>' : ''}
                </span>
                <div>
                    <div class="post-author">${escapeHtml(post.fullname)} (@${escapeHtml(post.username)})
                        ${post.author_is_pro ? '<span class="mon-pro-badge">PRO</span>' : ''}</div>
                    <div class="post-time">${formatDate(post.created_at)}</div>
                </div>
                ${isAuthor ? `<div style="margin-left:auto;">
                    <button class="edit-post-btn" data-id="${post.id}" data-content="${escapeHtml(post.content)}" data-media="${post.media || ''}"><i class="fas fa-edit"></i></button>
                    <button class="delete-post-btn" data-id="${post.id}"><i class="fas fa-trash"></i></button>
                </div>` : ''}
            </div>
            <div class="post-content" id="post-content-${post.id}">${renderContent(post.content)}</div>
            ${mediaHtml}
            <div class="post-actions">
                <div class="reaction-bar" data-post-id="${post.id}">${reactionBarInner(post)}</div>
                <button class="action-btn comment-toggle" data-id="${post.id}">
                    <i class="far fa-comment"></i> <span>${post.comments_count}</span>
                </button>
                ${!isAuthor ? `<button class="action-btn tip-btn"
                        data-user-id="${post.user_id}" data-post-id="${post.id}"
                        data-name="${escapeHtml(post.fullname)}">
                    <i class="fas fa-hand-holding-heart"></i> <span>Поддержать</span>
                </button>` : ''}
            </div>
            <div class="comments-section" id="comments-${post.id}">
                ${post.comments.map(c => `
                    <div class="comment-item">
                        <img class="comment-avatar" src="${c.avatar || '/default-avatar.png'}">
                        <div class="comment-text"><b>${escapeHtml(c.username)}</b> ${escapeHtml(c.content)}</div>
                    </div>
                `).join('')}
                <form class="comment-form" data-id="${post.id}">
                    <input type="text" placeholder="Написать комментарий..." class="comment-input" required>
                    <button type="submit" class="comment-submit"><i class="fas fa-paper-plane"></i></button>
                </form>
            </div>
        `;
        postsList.appendChild(postDiv);
    }
    attachPostEvents();
    // Рекламный слот: показывается только пользователям без Pro.
    if (window.KablanMoney) window.KablanMoney.insertFeedAd(postsList);
}

function attachPostEvents() {
    document.querySelectorAll('.reaction-chip').forEach(btn => {
        btn.removeEventListener('click', reactionHandler);
        btn.addEventListener('click', reactionHandler);
    });
    document.querySelectorAll('.reaction-add').forEach(btn => {
        btn.removeEventListener('click', reactionAddHandler);
        btn.addEventListener('click', reactionAddHandler);
    });
    document.querySelectorAll('.tag-chip').forEach(chip => {
        chip.removeEventListener('click', tagChipHandler);
        chip.addEventListener('click', tagChipHandler);
    });
    document.querySelectorAll('.comment-form').forEach(form => {
        form.removeEventListener('submit', commentHandler);
        form.addEventListener('submit', commentHandler);
    });
    document.querySelectorAll('.edit-post-btn').forEach(btn => {
        btn.removeEventListener('click', editPostHandler);
        btn.addEventListener('click', editPostHandler);
    });
    document.querySelectorAll('.delete-post-btn').forEach(btn => {
        btn.removeEventListener('click', deletePostHandler);
        btn.addEventListener('click', deletePostHandler);
    });
    document.querySelectorAll('.tip-btn').forEach(btn => {
        btn.removeEventListener('click', tipHandler);
        btn.addEventListener('click', tipHandler);
    });
}

// --- Реакции ---
function updateReactionBar(postId, data) {
    const bar = document.querySelector(`.reaction-bar[data-post-id="${postId}"]`);
    if (!bar) return;
    bar.innerHTML = reactionBarInner({ id: postId, reactions: data.reactions, my_reaction: data.mine });
    bar.querySelectorAll('.reaction-chip').forEach(btn => {
        btn.removeEventListener('click', reactionHandler);
        btn.addEventListener('click', reactionHandler);
        btn.classList.add('pop');
    });
    bar.querySelectorAll('.reaction-add').forEach(btn => {
        btn.removeEventListener('click', reactionAddHandler);
        btn.addEventListener('click', reactionAddHandler);
    });
}

async function sendReaction(postId, emoji) {
    const res = await fetch(`/api/posts/${postId}/react`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emoji })
    });
    if (!res.ok) return;
    updateReactionBar(postId, await res.json());
}

function reactionHandler(e) {
    e.preventDefault();
    const btn = e.currentTarget;
    sendReaction(btn.dataset.post, btn.dataset.emoji);
}

function reactionAddHandler(e) {
    e.preventDefault();
    const btn = e.currentTarget;
    closeReactionPopover();

    const pop = document.createElement('div');
    pop.className = 'reaction-popover';
    pop.id = 'reactionPopover';
    pop.innerHTML = REACTION_EMOJIS.map(emoji =>
        `<button data-emoji="${emoji}" title="Поставить реакцию">${emoji}</button>`).join('');
    document.body.appendChild(pop);

    const rect = btn.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(rect.left + window.scrollX, window.innerWidth - 260)) + 'px';
    pop.style.top = (rect.bottom + window.scrollY + 6) + 'px';

    pop.querySelectorAll('button').forEach(b => {
        b.addEventListener('click', async ev => {
            ev.stopPropagation();
            await sendReaction(btn.dataset.post, b.dataset.emoji);
            closeReactionPopover();
        });
    });
    setTimeout(() => document.addEventListener('click', closeReactionPopover, { once: true }), 0);
}

function closeReactionPopover() {
    const pop = document.getElementById('reactionPopover');
    if (pop) pop.remove();
}

function tagChipHandler(e) {
    e.preventDefault();
    const tag = e.currentTarget.dataset.tag;
    if (tag) setTagFilter(tag);
}

// --- Лента по хештегу ---
function renderTagFilter() {
    const host = document.getElementById('tagFilter');
    if (!host) return;
    if (!currentTag) { host.innerHTML = ''; return; }
    host.innerHTML = `<div class="tag-filter">
        <span><i class="fas fa-hashtag"></i> Лента по хештегу: ${escapeHtml(currentTag)}</span>
        <button id="clearTag" title="Сбросить фильтр">×</button>
    </div>`;
    const clear = document.getElementById('clearTag');
    if (clear) clear.addEventListener('click', () => setTagFilter(null));
}

function setTagFilter(tag) {
    currentTag = tag || null;
    renderTagFilter();
    loadFeed();
}

// Донат автору поста: окно с выбором суммы, оплата — через биллинг.
function tipHandler(e) {
    const btn = e.currentTarget;
    if (window.KablanMoney) {
        window.KablanMoney.openTipModal(btn.dataset.userId, btn.dataset.postId, btn.dataset.name);
    }
}

// --- Уведомления ---
async function refreshNotifications() {
    const res = await fetch('/api/notifications');
    if (!res.ok) return;
    const data = await res.json();

    const badge = document.getElementById('notifBadge');
    if (badge) {
        badge.textContent = data.unread > 9 ? '9+' : String(data.unread);
        badge.classList.toggle('show', data.unread > 0);
        badge.title = `Непрочитанных: ${data.unread}`;
    }

    const panel = document.getElementById('notifPanel');
    if (!panel) return;
    panel.innerHTML = `
        <div class="notif-head">
            <span>${data.items.length ? 'Уведомления' : ''}</span>
            ${data.unread ? '<button id="markAllRead">Прочитать все</button>' : ''}
        </div>
        ${data.items.length ? data.items.map(n => `
            <div class="notif-item ${n.is_read ? '' : 'unread'}" data-id="${n.id}">
                <img src="${n.avatar || '/default-avatar.png'}" alt="">
                <div>
                    <div class="notif-text">${escapeHtml(n.text)}</div>
                    ${n.post_content ? `<div class="notif-sub">${escapeHtml(n.post_content)}…</div>` : ''}
                    <div class="notif-time">${formatDate(n.created_at)}</div>
                </div>
            </div>`).join('')
            : '<div class="empty-state"><span class="emoji">🔔</span>Пока тихо. Поставьте реакции и напишите пост — уведомления появятся.</div>'}
    `;

    const markAll = document.getElementById('markAllRead');
    if (markAll) {
        markAll.addEventListener('click', async () => {
            await fetch('/api/notifications/read', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            await refreshNotifications();
        });
    }
    panel.querySelectorAll('.notif-item').forEach(item => {
        item.addEventListener('click', async () => {
            await fetch('/api/notifications/read', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: item.dataset.id })
            });
            await refreshNotifications();
        });
    });
}

function initNotifications() {
    const bell = document.getElementById('notifBell');
    const panel = document.getElementById('notifPanel');
    if (!bell || !panel) return;
    bell.addEventListener('click', async (e) => {
        e.stopPropagation();
        const willOpen = panel.style.display === 'none';
        panel.style.display = willOpen ? 'block' : 'none';
        if (willOpen) await refreshNotifications();
    });
    document.addEventListener('click', (e) => {
        if (panel.style.display === 'none') return;
        if (panel.contains(e.target) || bell.contains(e.target)) return;
        panel.style.display = 'none';
    });
}

// --- Кто онлайн ---
async function loadPresence() {
    const res = await fetch('/api/presence');
    if (!res.ok) return;
    const data = await res.json();

    const counter = document.getElementById('onlineCount');
    if (counter) counter.textContent = `${data.count} из ${data.total}`;

    const list = document.getElementById('onlineList');
    if (!list) return;
    list.innerHTML = data.online.length ? data.online.map(u => `
        <div class="online-item">
            <span class="avatar-wrap">
                <img src="${u.avatar || '/default-avatar.png'}" alt="">
                <span class="avatar-dot"></span>
            </span>
            <span>${escapeHtml(u.fullname)}</span>
        </div>`).join('') : '<div class="empty-state">Пока никого</div>';
}

// --- Тренды по хештегам ---
async function loadTrends() {
    const res = await fetch('/api/trends');
    if (!res.ok) return;
    const tags = await res.json();
    const host = document.getElementById('trendList');
    if (!host) return;
    if (!Array.isArray(tags) || !tags.length) {
        host.innerHTML = '<div class="empty-state">Добавьте #хештег в пост — он попадёт в тренды</div>';
        return;
    }
    host.innerHTML = tags.map((t, i) => `
        <div class="trend-item" data-tag="${escapeHtml(t.tag)}">
            <span class="trend-rank">${i + 1}</span>
            <span class="trend-tag">#${escapeHtml(t.tag)}</span>
            <span class="trend-count">${t.reactions || 0} реакций</span>
        </div>`).join('');
    host.querySelectorAll('.trend-item').forEach(item => {
        item.addEventListener('click', () => setTagFilter(item.dataset.tag));
    });
}

// --- Ачивки профиля ---
async function loadAchievements() {
    if (!currentUser) return;
    const res = await fetch(`/api/users/${currentUser.id}/achievements`);
    if (!res.ok) return;
    const data = await res.json();
    const host = document.getElementById('achievements');
    if (!host) return;
    host.innerHTML = data.items.map(a =>
        `<span class="ach-chip ${a.got ? '' : 'locked'}" title="${escapeHtml(a.title)}${a.got ? ' — получено' : ' — ещё нет'}">${a.emoji}</span>`
    ).join('');
}

// --- Эмодзи-панель композера ---
const COMPOSER_EMOJIS = ['😊', '😂', '🔥', '❤️', '👍', '🎉', '☕', '🌱', '🚀', '💡', '😮', '🙌', '📣', '✨', '🤝', '💬'];

function initEmojiPicker() {
    const btn = document.getElementById('emojiBtn');
    const picker = document.getElementById('emojiPicker');
    if (!btn || !picker) return;

    picker.innerHTML = COMPOSER_EMOJIS.map(e =>
        `<button type="button" data-emoji="${e}">${e}</button>`).join('');

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        picker.style.display = picker.style.display === 'none' ? 'flex' : 'none';
    });
    picker.querySelectorAll('button').forEach(b => {
        b.addEventListener('click', () => {
            const start = postContent.selectionStart ?? postContent.value.length;
            const end = postContent.selectionEnd ?? postContent.value.length;
            postContent.value = postContent.value.slice(0, start) + b.dataset.emoji + postContent.value.slice(end);
            postContent.focus();
            postContent.selectionStart = postContent.selectionEnd = start + b.dataset.emoji.length;
        });
    });
    document.addEventListener('click', (e) => {
        if (picker.style.display === 'none') return;
        if (picker.contains(e.target) || btn.contains(e.target)) return;
        picker.style.display = 'none';
    });
}

// --- Акцентный цвет интерфейса ---
function initAccent() {
    const saved = localStorage.getItem('accent') || 'indigo';
    document.documentElement.dataset.accent = saved;
    const dots = document.querySelectorAll('.accent-dot');
    dots.forEach(dot => {
        dot.classList.toggle('active', dot.dataset.accent === saved);
        dot.addEventListener('click', () => {
            document.documentElement.dataset.accent = dot.dataset.accent;
            localStorage.setItem('accent', dot.dataset.accent);
            dots.forEach(d => d.classList.toggle('active', d === dot));
        });
    });
}

initAccent();
initNotifications();
initEmojiPicker();

async function likeHandler(e) {
    const btn = e.currentTarget;
    const icon = btn.querySelector('i');
    icon.classList.add('like-animation');
    setTimeout(() => icon.classList.remove('like-animation'), 300);
    const postId = btn.dataset.id;
    const res = await fetch(`/api/posts/${postId}/like`, { method: 'POST' });
    if (res.ok) await loadFeed();
}

async function commentHandler(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const postId = form.dataset.id;
    const input = form.querySelector('.comment-input');
    const content = input.value.trim();
    if (!content) return;
    const res = await fetch(`/api/posts/${postId}/comment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content })
    });
    if (res.ok) await loadFeed();
}

async function editPostHandler(e) {
    const btn = e.currentTarget;
    const postId = btn.dataset.id;
    const oldContent = btn.dataset.content;
    const newContent = prompt('Редактировать пост:', oldContent);
    if (newContent && newContent.trim() !== oldContent) {
        const res = await fetch(`/api/posts/${postId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: newContent.trim(), media: null })
        });
        if (res.ok) await loadFeed();
        else alert('Ошибка редактирования');
    }
}

async function deletePostHandler(e) {
    const btn = e.currentTarget;
    const postId = btn.dataset.id;
    if (confirm('Удалить пост?')) {
        await fetch(`/api/posts/${postId}`, { method: 'DELETE' });
        await loadFeed();
        await loadProfile(currentUser.id);
    }
}

publishPostBtn.addEventListener('click', async () => {
    const content = postContent.value.trim();
    if (!content && !currentPostMedia) return alert('Напишите текст или прикрепите медиа');
    const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content || '', media: currentPostMedia || null })
    });
    if (res.ok) {
        postContent.value = '';
        currentPostMedia = null;
        if (mediaPreview) mediaPreview.innerHTML = '';
        if (postMediaInput) postMediaInput.value = '';
        await loadFeed();
        await loadProfile(currentUser.id);
    } else alert('Ошибка');
});

// --- Поиск друзей ---
let searchTimeout;
searchUserInput.addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => loadSearchResults(e.target.value), 300);
});

async function loadSearchResults(query) {
    if (!query.trim()) { searchResultsDiv.innerHTML = ''; return; }
    const res = await fetch(`/api/users/search?q=${encodeURIComponent(query)}`);
    const users = await res.json();
    searchResultsDiv.innerHTML = users.map(u => `
        <div class="search-item">
            <span><img src="${u.avatar || '/default-avatar.png'}" style="width:32px;border-radius:50%;"> ${escapeHtml(u.fullname)} (@${escapeHtml(u.username)})</span>
            <button class="follow-btn" data-id="${u.id}" data-following="${u.is_following}">${u.is_following ? 'Отписаться' : 'Подписаться'}</button>
        </div>
    `).join('');
    document.querySelectorAll('.follow-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const userId = btn.dataset.id;
            const res = await fetch(`/api/users/${userId}/follow`, { method: 'POST' });
            if (res.ok) {
                await loadSearchResults(searchUserInput.value);
                if (userId == currentUser.id) await loadProfile(currentUser.id);
            }
        });
    });
}

// --- Сообщества ---
async function loadCommunities() {
    const res = await fetch('/api/communities');
    allCommunities = await res.json();
    renderCommunitiesList(allCommunities);
}
function renderCommunitiesList(communities) {
    communitiesContainer.innerHTML = communities.map(c => `
        <div class="card community-card">
            <img src="${c.avatar}" class="community-avatar">
            <h3>${escapeHtml(c.name)}</h3>
            <p>${escapeHtml(c.description)}</p>
            <p>👥 ${c.members_count} участников</p>
            ${c.is_private ? '<p><i class="fas fa-lock"></i> Закрытое</p>' : ''}
            ${c.is_member ? 
                `<button class="leave-comm-btn" data-id="${c.id}">Покинуть</button>` :
                `<button class="join-comm-btn" data-id="${c.id}">Вступить</button>`
            }
            <button class="view-comm-btn" data-id="${c.id}">Просмотр</button>
        </div>
    `).join('');
    document.querySelectorAll('.join-comm-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const id = btn.dataset.id;
            const res = await fetch(`/api/communities/${id}/join`, { method: 'POST' });
            if (res.status === 400) {
                const err = await res.json();
                if (err.error && err.error.includes('пароль')) {
                    const pwd = prompt('Сообщество закрытое. Введите пароль:');
                    if (pwd) {
                        const pwdRes = await fetch(`/api/communities/${id}/join-with-password`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ password: pwd })
                        });
                        if (pwdRes.ok) alert('Вы вступили!'); else alert('Неверный пароль');
                        await loadCommunities();
                    }
                } else alert(err.error);
            } else if (res.ok) {
                await loadCommunities();
            }
        });
    });
    document.querySelectorAll('.leave-comm-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            await fetch(`/api/communities/${btn.dataset.id}/join`, { method: 'DELETE' });
            await loadCommunities();
        });
    });
    document.querySelectorAll('.view-comm-btn').forEach(btn => {
        btn.addEventListener('click', () => viewCommunity(btn.dataset.id));
    });
}
if (communitySearchInput) {
    communitySearchInput.addEventListener('input', (e) => {
        const q = e.target.value.toLowerCase();
        const filtered = allCommunities.filter(c => c.name.toLowerCase().includes(q) || (c.description && c.description.toLowerCase().includes(q)));
        renderCommunitiesList(filtered);
    });
}
createCommunityBtn.addEventListener('click', async () => {
    const name = communityName.value.trim();
    const description = communityDesc.value.trim();
    const isPrivate = communityPrivate.checked;
    let password = null;
    if (isPrivate) password = communityPassword.value;
    if (!name) return alert('Введите название');
    if (isPrivate && !password) return alert('Укажите пароль для закрытого сообщества');
    const res = await fetch('/api/communities', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, is_private: isPrivate, password })
    });
    if (res.ok) {
        communityName.value = '';
        communityDesc.value = '';
        communityPrivate.checked = false;
        communityPassword.style.display = 'none';
        communityPassword.value = '';
        await loadCommunities();
    } else alert('Ошибка создания');
});

async function viewCommunity(commId) {
    currentCommunityId = commId;
    const res = await fetch(`/api/communities/${commId}`);
    const data = await res.json();
    const { community, posts, needPassword } = data;
    if (needPassword && !community.is_member) {
        const pwd = prompt(`Сообщество "${community.name}" закрытое. Введите пароль:`);
        if (pwd) {
            const joinRes = await fetch(`/api/communities/${commId}/join-with-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: pwd })
            });
            if (joinRes.ok) {
                alert('Вы вступили!');
                await viewCommunity(commId);
            } else alert('Неверный пароль');
        }
        return;
    }
    document.getElementById('communitiesContainer').style.display = 'none';
    selectedCommunityView.style.display = 'block';
    let avatarHtml = `<img src="${community.avatar}" class="community-avatar" id="communityAvatarImg">`;
    if (community.creator_id === currentUser.id) {
        avatarHtml += `<button id="changeCommunityAvatarBtn" class="btn-secondary">Сменить аватар</button>`;
    }
    communityPostsList.innerHTML = `
        <div class="card">
            ${avatarHtml}
            <h3>${escapeHtml(community.name)}</h3>
            <p>${escapeHtml(community.description)}</p>
            ${community.is_private ? '<p><i class="fas fa-lock"></i> Закрытое сообщество</p>' : ''}
        </div>
    `;
    for (const post of posts) {
        const postDiv = document.createElement('div');
        postDiv.className = 'card community-post-card';
        const likeClass = post.liked_by_me ? 'liked' : '';
        const likeIcon = post.liked_by_me ? 'fas fa-heart' : 'far fa-heart';
        const isAuthor = post.user_id === currentUser.id;
        let mediaHtml = '';
        if (post.media) {
            if (post.media.startsWith('data:image')) {
                mediaHtml = `<div class="post-media"><img src="${post.media}" style="max-width:100%; border-radius:12px; margin-top:8px;"></div>`;
            } else if (post.media.startsWith('data:video')) {
                mediaHtml = `<div class="post-media"><video src="${post.media}" controls style="max-width:100%; border-radius:12px; margin-top:8px;"></video></div>`;
            }
        }
        postDiv.innerHTML = `
            <div class="post-header">
                <img class="post-avatar" src="${post.avatar || '/default-avatar.png'}">
                <div><b>${escapeHtml(post.fullname)}</b> <small>${new Date(post.created_at).toLocaleString()}</small></div>
                ${isAuthor ? `<div style="margin-left:auto;">
                    <button class="edit-comm-post-btn" data-id="${post.id}" data-content="${escapeHtml(post.content)}" data-media="${post.media || ''}"><i class="fas fa-edit"></i></button>
                    <button class="delete-comm-post-btn" data-id="${post.id}"><i class="fas fa-trash"></i></button>
                </div>` : ''}
            </div>
            <div class="post-content" id="comm-post-content-${post.id}">${escapeHtml(post.content)}</div>
            ${mediaHtml}
            <div class="post-actions">
                <button class="action-btn comm-like-btn" data-id="${post.id}">
                    <i class="${likeIcon}"></i> <span>${post.likes_count || 0}</span>
                </button>
                <button class="action-btn comm-comment-toggle" data-id="${post.id}">
                    <i class="far fa-comment"></i> <span>Комментарии</span>
                </button>
            </div>
            <div class="community-comments-section" id="comm-comments-${post.id}" style="display:none;"></div>
        `;
        communityPostsList.appendChild(postDiv);
    }
    attachCommunityEvents();
    if (community.creator_id === currentUser.id) {
        const changeAvatarBtn = document.getElementById('changeCommunityAvatarBtn');
        if (changeAvatarBtn) {
            changeAvatarBtn.addEventListener('click', async () => {
                const fileInput = document.createElement('input');
                fileInput.type = 'file';
                fileInput.accept = 'image/*';
                fileInput.onchange = async (e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = async (ev) => {
                        const base64 = ev.target.result;
                        const res = await fetch(`/api/communities/${commId}/avatar`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ avatar: base64 })
                        });
                        if (res.ok) {
                            alert('Аватар обновлён');
                            await viewCommunity(commId);
                        } else alert('Ошибка');
                    };
                    reader.readAsDataURL(file);
                };
                fileInput.click();
            });
        }
    }
}

function attachCommunityEvents() {
    document.querySelectorAll('.comm-like-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const icon = btn.querySelector('i');
            icon.classList.add('like-animation');
            setTimeout(() => icon.classList.remove('like-animation'), 300);
            const postId = btn.dataset.id;
            await fetch(`/api/community-posts/${postId}/like`, { method: 'POST' });
            await viewCommunity(currentCommunityId);
        });
    });
    document.querySelectorAll('.comm-comment-toggle').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const postId = btn.dataset.id;
            const commentsDiv = document.getElementById(`comm-comments-${postId}`);
            if (commentsDiv.style.display === 'none') {
                const res = await fetch(`/api/community-posts/${postId}/comments`);
                const comments = await res.json();
                commentsDiv.innerHTML = comments.map(c => `
                    <div class="comment-item">
                        <img class="comment-avatar" src="${c.avatar || '/default-avatar.png'}">
                        <div class="comment-text"><b>${escapeHtml(c.username)}</b> ${escapeHtml(c.content)}</div>
                    </div>
                `).join('') + `
                    <form class="comm-comment-form" data-id="${postId}">
                        <input type="text" placeholder="Написать комментарий..." class="comment-input" required>
                        <button type="submit">Отправить</button>
                    </form>
                `;
                commentsDiv.style.display = 'block';
                commentsDiv.querySelector('form').addEventListener('submit', async (ev) => {
                    ev.preventDefault();
                    const inp = ev.target.querySelector('.comment-input');
                    const content = inp.value.trim();
                    if (!content) return;
                    await fetch(`/api/community-posts/${postId}/comment`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ content })
                    });
                    await viewCommunity(currentCommunityId);
                });
            } else {
                commentsDiv.style.display = 'none';
            }
        });
    });
    document.querySelectorAll('.edit-comm-post-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const postId = btn.dataset.id;
            const oldContent = btn.dataset.content;
            const newContent = prompt('Редактировать пост:', oldContent);
            if (newContent && newContent.trim() !== oldContent) {
                const res = await fetch(`/api/community-posts/${postId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content: newContent.trim(), media: null })
                });
                if (res.ok) await viewCommunity(currentCommunityId);
                else alert('Ошибка');
            }
        });
    });
    document.querySelectorAll('.delete-comm-post-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            const postId = btn.dataset.id;
            if (confirm('Удалить пост?')) {
                await fetch(`/api/community-posts/${postId}`, { method: 'DELETE' });
                await viewCommunity(currentCommunityId);
            }
        });
    });
}

publishCommunityPostBtn.addEventListener('click', async () => {
    if (!currentCommunityId) return alert('Выберите сообщество');
    const content = communityPostContent.value.trim();
    if (!content && !currentCommunityPostMedia) return alert('Введите текст или прикрепите медиа');
    const res = await fetch(`/api/communities/${currentCommunityId}/posts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: content || '', media: currentCommunityPostMedia || null })
    });
    if (res.ok) {
        communityPostContent.value = '';
        currentCommunityPostMedia = null;
        if (communityMediaPreview) communityMediaPreview.innerHTML = '';
        if (communityMediaInput) communityMediaInput.value = '';
        await viewCommunity(currentCommunityId);
    } else alert('Ошибка');
});
backToCommunitiesBtn.addEventListener('click', () => {
    selectedCommunityView.style.display = 'none';
    document.getElementById('communitiesContainer').style.display = 'block';
    currentCommunityId = null;
});

// --- Личные сообщения ---
async function loadDialogs() {
    const res = await fetch('/api/messages/dialogs');
    const dialogs = await res.json();
    dialogsListEl.innerHTML = dialogs.map(d => `
        <div class="dialog-item" data-userid="${d.id}">
            <img src="${d.avatar || '/default-avatar.png'}" style="width:40px;height:40px;border-radius:50%;">
            <div><b>${escapeHtml(d.fullname)}</b> (@${escapeHtml(d.username)})<br>
            <small>${escapeHtml((d.last_message || '').substring(0, 50))}</small>
            ${d.unread > 0 ? `<span class="unread-badge">${d.unread}</span>` : ''}
            </div>
        </div>
    `).join('');
    document.querySelectorAll('.dialog-item').forEach(el => {
        el.addEventListener('click', () => openChat(el.dataset.userid));
    });
}
async function openChat(userId) {
    currentChatUserId = userId;
    const res = await fetch(`/api/messages/${userId}`);
    const messages = await res.json();
    chatMessagesDiv.innerHTML = messages.map(m => `
        <div class="message ${m.from_user_id == currentUser.id ? 'outgoing' : 'incoming'}">
            <strong>${escapeHtml(m.from_fullname)}</strong>: ${escapeHtml(m.content)}<br>
            <small>${new Date(m.created_at).toLocaleString()}</small>
        </div>
    `).join('');
    chatForm.style.display = 'flex';
    chatMessagesDiv.scrollTop = chatMessagesDiv.scrollHeight;
    await loadDialogs();
}
sendMessageBtn.addEventListener('click', async () => {
    if (!currentChatUserId) return;
    const content = messageInput.value.trim();
    if (!content) return;
    const res = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to_user_id: currentChatUserId, content })
    });
    if (res.ok) {
        messageInput.value = '';
        await openChat(currentChatUserId);
        await loadDialogs();
        await loadQuickDialogs();
    } else alert('Ошибка отправки');
});

// --- Быстрые панели ---
async function loadQuickDialogs() {
    const res = await fetch('/api/messages/dialogs');
    const dialogs = await res.json();
    quickDialogsDiv.innerHTML = dialogs.slice(0,5).map(d => `
        <div class="quick-dialog-item" data-userid="${d.id}">
            <img src="${d.avatar || '/default-avatar.png'}" style="width:32px;border-radius:50%;">
            <div>${escapeHtml(d.fullname)}</div>
        </div>
    `).join('');
    document.querySelectorAll('.quick-dialog-item').forEach(el => {
        el.addEventListener('click', () => {
            document.querySelector('.tab-btn[data-tab="messages"]').click();
            openChat(el.dataset.userid);
        });
    });
}
async function loadQuickCommunities() {
    const res = await fetch('/api/quick/communities');
    const communities = await res.json();
    quickCommunitiesDiv.innerHTML = communities.map(c => `
        <div class="quick-community-item" data-id="${c.id}">
            <img src="${c.avatar}" style="width:32px;border-radius:50%;">
            <div>${escapeHtml(c.name)}</div>
        </div>
    `).join('');
    document.querySelectorAll('.quick-community-item').forEach(el => {
        el.addEventListener('click', () => {
            document.querySelector('.tab-btn[data-tab="communities"]').click();
            viewCommunity(el.dataset.id);
        });
    });
}
async function loadTrending() {
    const res = await fetch('/api/trending');
    const posts = await res.json();
    trendingPostsDiv.innerHTML = posts.map(p => `
        <div class="trending-post-item">
            <b>${escapeHtml(p.fullname)}</b><br>
            ${escapeHtml(p.content.substring(0, 80))}...<br>
            ❤️ ${p.likes_count} лайков
        </div>
    `).join('');
}

// --- Старт ---
(async () => {
    const meRes = await fetch('/api/me');
    if (meRes.ok) {
        currentUser = await meRes.json();
        await loadApp();
    } else {
        authPanel.style.display = 'flex';
        mainApp.style.display = 'none';
    }
})();