const db = require('../db');

/**
 * Idempotently ensures all G-CARS 2.0 tables and columns exist in the
 * configured MySQL/MariaDB database on startup, so deploying against a
 * legacy database dump never fails with ER_NO_SUCH_TABLE or ER_BAD_FIELD_ERROR.
 */
async function ensureSchema() {
  // 1. V2 Tables
  await db.query(`
    CREATE TABLE IF NOT EXISTS capex_quarterly_budget (
      id INT(11) NOT NULL AUTO_INCREMENT,
      year INT(11) NOT NULL,
      quarter ENUM('Q1','Q2','Q3','Q4') NOT NULL,
      category ENUM('IT','Tools') NOT NULL DEFAULT 'IT',
      amount DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      allow_overflow TINYINT(1) DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY unique_quarter_category (year, quarter, category)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS capex_request_items (
      id INT(11) NOT NULL AUTO_INCREMENT,
      capex_request_id BIGINT(20) NOT NULL,
      asset_type INT(11) DEFAULT NULL,
      asset_name VARCHAR(255) NOT NULL,
      asset_description TEXT DEFAULT NULL,
      asset_quantity INT(11) DEFAULT 1,
      amount_ext_gst DECIMAL(14,2) DEFAULT NULL,
      procurement VARCHAR(50) DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY capex_request_id (capex_request_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS capex_sso_tokens (
      id INT(11) NOT NULL AUTO_INCREMENT,
      token VARCHAR(64) NOT NULL,
      emp_no VARCHAR(100) NOT NULL,
      used TINYINT(1) NOT NULL DEFAULT 0,
      expires_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY token (token)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key VARCHAR(100) NOT NULL,
      setting_value TEXT DEFAULT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (setting_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS gcars_workflows (
      id INT(11) NOT NULL AUTO_INCREMENT,
      name VARCHAR(100) NOT NULL,
      description TEXT DEFAULT NULL,
      request_type VARCHAR(20) DEFAULT 'BOTH',
      min_amount DECIMAL(14,2) DEFAULT 0.00,
      max_amount DECIMAL(14,2) DEFAULT 999999999.00,
      is_default TINYINT(1) DEFAULT 0,
      is_active TINYINT(1) DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS gcars_workflow_config (
      id INT(11) NOT NULL AUTO_INCREMENT,
      flow_id INT(11) DEFAULT 1,
      flow_name VARCHAR(100) DEFAULT 'Standard',
      step_order INT(11) NOT NULL DEFAULT 0,
      step_name VARCHAR(100) NOT NULL,
      department VARCHAR(100) NOT NULL DEFAULT 'All',
      role_key VARCHAR(50) NOT NULL,
      label VARCHAR(150) NOT NULL,
      amount_min DECIMAL(14,2) NOT NULL DEFAULT 0.00,
      amount_max DECIMAL(14,2) NOT NULL DEFAULT 9999999999.00,
      applies_to VARCHAR(20) NOT NULL DEFAULT 'BOTH',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      description TEXT DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);

  // 2. V2 Columns on Legacy Tables
  const columnChecks = [
    { table: 'capex_request', column: 'is_multi_asset', def: 'TINYINT(1) DEFAULT 0' },
    { table: 'capex_request', column: 'target_sbu', def: 'VARCHAR(100) DEFAULT NULL' },
    { table: 'capex_request', column: 'target_location', def: 'VARCHAR(100) DEFAULT NULL' },
    { table: 'capex_request', column: 'sap_status', def: 'VARCHAR(50) DEFAULT NULL' },
    { table: 'capex_request', column: 'sap_packet_generated_at', def: 'DATETIME DEFAULT NULL' },
    { table: 'capex_request_track', column: 'emp_no', def: 'VARCHAR(255) DEFAULT NULL' },
    { table: 'users', column: 'default_flow_id', def: 'INT(11) DEFAULT NULL' },
  ];

  for (const { table, column, def } of columnChecks) {
    try {
      const [cols] = await db.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
      if (cols.length === 0) {
        await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${def}`);
        console.log(`✅ Added missing column ${table}.${column}`);
      }
    } catch (err) {
      console.warn(`⚠️ Schema check skipped for ${table}.${column}:`, err.message);
    }
  }

  // 3. Relax legacy NOT NULL columns without defaults (for MySQL STRICT_TRANS_TABLES compatibility)
  const modifyChecks = [
    { table: 'capex_request', column: 'status', sql: "MODIFY COLUMN `status` VARCHAR(100) NOT NULL DEFAULT 'Initiated'" },
    { table: 'capex_request', column: 'it_reviewer_comment', sql: 'MODIFY COLUMN `it_reviewer_comment` TEXT NULL DEFAULT NULL' },
    { table: 'capex_request', column: 'non_budgeted_itreviewer_comment', sql: 'MODIFY COLUMN `non_budgeted_itreviewer_comment` INT(11) NULL DEFAULT NULL' },
    { table: 'capex_request_track', column: 'previous_opt', sql: "MODIFY COLUMN `previous_opt` VARCHAR(255) NULL DEFAULT ''" },
    { table: 'capex_request_track', column: 'status', sql: "MODIFY COLUMN `status` VARCHAR(50) NULL DEFAULT 'Inprogress'" },
    { table: 'capex_notification', column: 'status', sql: "MODIFY COLUMN `status` VARCHAR(50) NOT NULL DEFAULT 'new'" },
    { table: 'gcars_workflow_config', column: 'applies_to', sql: "MODIFY COLUMN `applies_to` VARCHAR(20) NOT NULL DEFAULT 'BOTH'" },
    { table: 'gcars_workflows', column: 'request_type', sql: "MODIFY COLUMN `request_type` VARCHAR(20) DEFAULT 'BOTH'" },
  ];

  for (const { table, column, sql } of modifyChecks) {
    try {
      const [cols] = await db.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
      if (cols.length > 0) {
        await db.query(`ALTER TABLE \`${table}\` ${sql}`);
      }
    } catch (err) {
      console.warn(`⚠️ Schema relax skipped for ${table}.${column}:`, err.message);
    }
  }

  console.log('✅ V2 database schema verified');
}

module.exports = ensureSchema;
