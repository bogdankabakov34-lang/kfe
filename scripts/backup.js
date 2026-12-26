// ============================================================================
//  Резервная копия базы.
//
//      npm run backup
//
//  Копирует database.sqlite в backups/kablan-<дата>.sqlite через VACUUM INTO:
//  копия получается целостной даже при работающем сервере и в режиме WAL.
//  Простое `cp database.sqlite` в WAL-режиме может дать битую копию.
// ============================================================================

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const dbPath = process.env.DB_PATH || './database.sqlite';
const backupDir = process.env.BACKUP_DIR || path.join(process.cwd(), 'backups');

if (!fs.existsSync(dbPath)) {
    console.error(`База не найдена: ${dbPath}`);
    process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
const target = path.join(backupDir, `kablan-${stamp}.sqlite`);

const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Не удалось открыть базу:', err.message);
        process.exit(1);
    }

    // VACUUM INTO — целостный снимок одним запросом (SQLite 3.27+).
    db.run('VACUUM INTO ?', [target], (runErr) => {
        if (!runErr) return finish();

        // Запасной путь: потоковое копирование средствами драйвера.
        db.backup(target, (backupErr) => {
            if (backupErr) {
                console.error('Не удалось сделать копию:', backupErr.message);
                db.close();
                process.exit(1);
            }
            finish();
        });
    });

    function finish() {
        db.close();
        const size = fs.statSync(target).size;
        console.log(`Готово: ${target} (${(size / 1024 / 1024).toFixed(2)} МБ)`);
        console.log('Скопируйте файл за пределы сервера — копия на том же диске не спасает от сбоя диска.');
    }
});
