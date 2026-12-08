/**
 * Simple JSON file database - zero dependencies, no native modules
 * Stores data in JSON files, provides SQL-like interface
 */

const fs = require('fs');
const path = require('path');

class JsonDB {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.cache = new Map();
    this.dirty = new Set();
    this.saveInterval = null;

    // Ensure data directory exists
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    // Auto-save every 5 seconds
    this.saveInterval = setInterval(() => this.flush(), 5000);

    // Load all tables on init
    this.tables = ['sensor_logs', 'settings', 'control_commands', 'login_attempts', 'sessions'];
    this.tables.forEach(table => this.load(table));
  }

  getFilePath(table) {
    return path.join(this.dataDir, `${table}.json`);
  }

  load(table) {
    const filePath = this.getFilePath(table);
    if (fs.existsSync(filePath)) {
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        this.cache.set(table, Array.isArray(data) ? data : []);
      } catch (e) {
        console.error(`Failed to load ${table}:`, e);
        this.cache.set(table, []);
      }
    } else {
      this.cache.set(table, []);
    }
    return this.cache.get(table);
  }

  save(table) {
    const filePath = this.getFilePath(table);
    const data = this.cache.get(table) || [];
    try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
      this.dirty.delete(table);
    } catch (e) {
      console.error(`Failed to save ${table}:`, e);
    }
  }

  flush() {
    this.dirty.forEach(table => this.save(table));
  }

  close() {
    if (this.saveInterval) {
      clearInterval(this.saveInterval);
    }
    this.flush();
  }

  // Get all rows
  all(table) {
    return this.cache.get(table) || [];
  }

  // Get first row matching condition
  get(table, condition) {
    const rows = this.cache.get(table) || [];
    return rows.find(row => this.match(row, condition)) || null;
  }

  // Get multiple rows matching condition
  filter(table, condition) {
    const rows = this.cache.get(table) || [];
    return rows.filter(row => this.match(row, condition));
  }

  match(row, condition) {
    if (!condition) return true;
    return Object.entries(condition).every(([key, value]) => row[key] === value);
  }

  // Insert row, return { lastInsertRowid }
  run(table, row) {
    const rows = this.cache.get(table) || [];
    const id = rows.length > 0 ? Math.max(...rows.map(r => r.id || 0)) + 1 : 1;
    const newRow = { id, ...row, created_at: row.created_at || new Date().toISOString() };
    rows.push(newRow);
    this.dirty.add(table);
    return { lastInsertRowid: id, changes: 1 };
  }

  // Update rows matching condition
  update(table, updates, condition) {
    const rows = this.cache.get(table) || [];
    let changes = 0;
    rows.forEach(row => {
      if (this.match(row, condition)) {
        Object.assign(row, updates);
        changes++;
      }
    });
    if (changes > 0) this.dirty.add(table);
    return { changes };
  }

  // Delete rows matching condition
  delete(table, condition) {
    const rows = this.cache.get(table) || [];
    const initialLength = rows.length;
    const filtered = rows.filter(row => !this.match(row, condition));
    this.cache.set(table, filtered);
    if (filtered.length !== initialLength) this.dirty.add(table);
    return { changes: initialLength - filtered.length };
  }

  // Execute raw SQL-like query (limited support)
  exec(sql) {
    // Only support CREATE TABLE IF NOT EXISTS for compatibility
    if (sql.includes('CREATE TABLE IF NOT EXISTS')) {
      const match = sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/i);
      if (match) {
        const table = match[1];
        if (!this.cache.has(table)) {
          this.cache.set(table, []);
        }
      }
    }
    return { changes: 0 };
  }

  prepare(sql) {
    // Very basic prepared statement support for common patterns
    const trimmed = sql.trim().toUpperCase();

    if (trimmed.startsWith('INSERT INTO')) {
      const tableMatch = sql.match(/INSERT INTO\s+(\w+)/i);
      const table = tableMatch ? tableMatch[1] : null;
      return {
        run: (...values) => {
          // Parse column names from SQL
          const colsMatch = sql.match(/\(([^)]+)\)/);
          const columns = colsMatch ? colsMatch[1].split(',').map(c => c.trim()) : [];
          const row = {};
          columns.forEach((col, i) => row[col] = values[i]);
          return this.run(table, row);
        }
      };
    }

    if (trimmed.startsWith('UPDATE')) {
      const tableMatch = sql.match(/UPDATE\s+(\w+)/i);
      const table = tableMatch ? tableMatch[1] : null;
      const whereMatch = sql.match(/WHERE\s+(.+)$/i);
      return {
        run: (...values) => {
          // Simple WHERE key = ? support
          let condition = {};
          if (whereMatch) {
            const where = whereMatch[1];
            const keyMatch = where.match(/(\w+)\s*=\s*\?/);
            if (keyMatch) {
              condition[keyMatch[1]] = values[values.length - 1];
            }
          }
          // Parse SET columns
          const setMatch = sql.match(/SET\s+(.+)\s+WHERE/i);
          const updates = {};
          if (setMatch) {
            setMatch[1].split(',').forEach((part, i) => {
              const col = part.trim().split('=')[0].trim();
              updates[col] = values[i];
            });
          }
          return this.update(table, updates, condition);
        }
      };
    }

    if (trimmed.startsWith('SELECT')) {
      const tableMatch = sql.match(/FROM\s+(\w+)/i);
      const table = tableMatch ? tableMatch[1] : null;
      const whereMatch = sql.match(/WHERE\s+(.+)$/i);
      const orderMatch = sql.match(/ORDER BY\s+(\w+)\s+(ASC|DESC)/i);
      const limitMatch = sql.match(/LIMIT\s+(\d+)/i);

      return {
        get: (...values) => {
          let condition = {};
          if (whereMatch) {
            const where = whereMatch[1];
            const keyMatch = where.match(/(\w+)\s*=\s*\?/);
            if (keyMatch) {
              condition[keyMatch[1]] = values[0];
            }
          }
          let rows = this.filter(table, condition);
          if (orderMatch) {
            const col = orderMatch[1];
            const desc = orderMatch[2] === 'DESC';
            rows.sort((a, b) => desc ? (b[col] - a[col]) : (a[col] - b[col]));
          }
          if (limitMatch) {
            rows = rows.slice(0, parseInt(limitMatch[1]));
          }
          return rows[0] || null;
        },
        all: (...values) => {
          let condition = {};
          if (whereMatch) {
            const where = whereMatch[1];
            const keyMatch = where.match(/(\w+)\s*=\s*\?/);
            if (keyMatch) {
              condition[keyMatch[1]] = values[0];
            }
          }
          let rows = this.filter(table, condition);
          if (orderMatch) {
            const col = orderMatch[1];
            const desc = orderMatch[2] === 'DESC';
            rows.sort((a, b) => desc ? (b[col] - a[col]) : (a[col] - b[col]));
          }
          if (limitMatch) {
            rows = rows.slice(0, parseInt(limitMatch[1]));
          }
          return rows;
        }
      };
    }

    // Fallback
    return {
      run: () => ({ lastInsertRowid: 0, changes: 0 }),
      get: () => null,
      all: () => []
    };
  }
}

module.exports = { JsonDB };