// Небольшие утилиты для работы с sqlite3 в стиле async/await
// и безопасные миграции схемы (добавление колонок в существующую базу).

// Оборачиваем callback-API sqlite3 в промисы.
function wrap(db) {
    return {
        get: (sql, params = []) => new Promise((resolve, reject) => {
            db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
        }),
        all: (sql, params = []) => new Promise((resolve, reject) => {
            db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
        }),
        run: (sql, params = []) => new Promise((resolve, reject) => {
            db.run(sql, params, function (err) {
                if (err) return reject(err);
                resolve({ lastID: this.lastID, changes: this.changes });
            });
        }),
        exec: (sql) => new Promise((resolve, reject) => {
            db.exec(sql, err => err ? reject(err) : resolve());
        })
    };
}

// Есть ли колонка в таблице (SQLite не умеет ADD COLUMN IF NOT EXISTS)
async function hasColumn(dbq, table, column) {
    const rows = await dbq.all(`PRAGMA table_info(${table})`);
    return rows.some(r => r.name === column);
}

// Добавляет колонку, только если её ещё нет. Безопасно для существующих баз.
async function addColumnIfMissing(dbq, table, column, definition) {
    if (await hasColumn(dbq, table, column)) return false;
    await dbq.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
}

// Обёртка над функцией-обработчиком express: ловит исключения и отвечает 500,
// чтобы один упавший запрос не ронял весь процесс.
function safe(handler) {
    return (req, res, next) => {
        Promise.resolve(handler(req, res, next)).catch(err => {
            console.error('[api]', req.method, req.originalUrl, '-', err.message);
            if (!res.headersSent) res.status(500).json({ error: 'Внутренняя ошибка сервера' });
        });
    };
}

// Сколько должен заплатить автор контента после комиссии платформы.
function splitFee(amount, feePercent) {
    const fee = Math.round(amount * feePercent / 100);
    return { fee, net: amount - fee };
}

module.exports = { wrap, hasColumn, addColumnIfMissing, safe, splitFee };
