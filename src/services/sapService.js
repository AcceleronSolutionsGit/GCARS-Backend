const fs = require('fs');
const path = require('path');
const db = require('../db');

/**
 * Resolves SAP Export / Import directories.
 * Matches legacy GCARS paths (/SAPX/Export and /SAPX/Import) when configured via env,
 * with safe local fallback inside backend/src/outbound_sap and inbound_sap.
 */
function getSapExportDir() {
  return process.env.SAP_EXPORT_DIR || path.join(__dirname, '../outbound_sap');
}

function getSapImportDir() {
  return process.env.SAP_IMPORT_DIR || path.join(__dirname, '../inbound_sap');
}

function escapeXml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDDMMYYYY(dt) {
  if (!dt) return '';
  const d = new Date(dt);
  if (isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

function parseDDMMYYYY(str) {
  if (!str) return null;
  const m = String(str).trim().match(/^(\d{2})[./-](\d{2})[./-](\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function xmlTag(name, val) {
  return `<${name}>${escapeXml(val)}</${name}>`;
}

/**
 * Lightweight zero-dependency XML block & tag extractor for SAP flat XML packets
 * (<SanctionDtl> or <SANCTION_DTL>).
 */
function parseXmlBlocks(xmlText, blockTag) {
  const blocks = [];
  const blockRe = new RegExp(`<${blockTag}[^>]*>([\\s\\S]*?)<\\/${blockTag}>`, 'gi');
  let m;
  while ((m = blockRe.exec(xmlText)) !== null) {
    const inner = m[1];
    const obj = {};
    const tagRe = /<([A-Za-z0-9_]+)>([\s\S]*?)<\/\1>/g;
    let tm;
    while ((tm = tagRe.exec(inner)) !== null) {
      obj[tm[1]] = tm[2]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .trim();
    }
    blocks.push(obj);
  }
  return blocks;
}

/**
 * Builds one <SanctionDtl> XML block matching legacy SendCapexRequest.php verbatim.
 */
async function buildSanctionDtlXml(cr) {
  const [empRows] = await db.query(
    'SELECT * FROM capex_master_employee WHERE emp_no = ? ORDER BY id DESC LIMIT 1',
    [cr.emp_no]
  );
  const emp = empRows[0] || {};

  let supName = '';
  if (emp.rpt_code) {
    const [supRows] = await db.query(
      'SELECT name FROM capex_master_employee WHERE emp_no = ? ORDER BY id DESC LIMIT 1',
      [emp.rpt_code]
    );
    supName = supRows[0]?.name || '';
  }

  let assetType = {};
  let assetTypeId = cr.asset_type;
  if (!assetTypeId && cr.budget_allocation_id) {
    const [alRows] = await db.query('SELECT asset_type FROM capex_allocation WHERE id = ? LIMIT 1', [cr.budget_allocation_id]);
    assetTypeId = alRows[0]?.asset_type;
  }
  if (assetTypeId) {
    const [atRows] = await db.query(
      `SELECT at2.*, ag.name as asset_group_name
       FROM capex_master_asset_type at2
       LEFT JOIN capex_master_asset_group ag ON ag.id = at2.asset_group
       WHERE at2.id = ? LIMIT 1`,
      [assetTypeId]
    );
    assetType = atRows[0] || {};
  }

  let budgetTypeName = '';
  if (cr.budget_type) {
    const [btRows] = await db.query('SELECT budget_type FROM capex_budget_type WHERE id = ? LIMIT 1', [cr.budget_type]);
    budgetTypeName = btRows[0]?.budget_type || '';
  }

  const plant = cr.is_loc_request === 'Y' ? (cr.loc_plant ?? emp.plant ?? '') : (emp.plant ?? '');
  const locCode = cr.is_loc_request === 'Y' ? (cr.loc_location ?? emp.loc_code ?? '') : (emp.loc_code ?? '');

  return [
    '  <SanctionDtl>',
    `    ${xmlTag('SanctionNo', cr.sanction_no || cr.capex_no)}`,
    `    ${xmlTag('CompanyCode', emp.compcode || '1000')}`,
    `    ${xmlTag('AssetClass', assetType.sap_asset_class || cr.asset_class || '')}`,
    `    ${xmlTag('AssetDesc', cr.asset_description || cr.asset_name || '')}`,
    `    ${xmlTag('AssetGroup', assetType.asset_group_name || '')}`,
    `    ${xmlTag('AssetType', assetType.asset_name || '')}`,
    `    ${xmlTag('CostCentre', cr.costcentre || '')}`,
    `    ${xmlTag('Plant', plant)}`,
    `    ${xmlTag('Location', locCode)}`,
    `    ${xmlTag('Quantity', cr.asset_quantity || 1)}`,
    `    ${xmlTag('Manufacturer', cr.manufacturer || '')}`,
    `    ${xmlTag('VendorCode', cr.sap_vender_code1 || '')}`,
    `    ${xmlTag('BlockKey', assetType.block_key || cr.block_key || '')}`,
    `    ${xmlTag('ProInd', assetType.procurement_indicator || '')}`,
    `    ${xmlTag('Bulk', cr.asset_counter || 'I')}`,
    `    ${xmlTag('EmpCode', emp.emp_no || cr.emp_no || '')}`,
    `    ${xmlTag('EmpName', emp.name || '')}`,
    `    ${xmlTag('EmpEmail', emp.email || '')}`,
    `    ${xmlTag('Grade', emp.grade || '')}`,
    `    ${xmlTag('Designation', emp.desg || '')}`,
    `    ${xmlTag('SBU', emp.sbu || '')}`,
    `    ${xmlTag('BroadFunc', emp.b_func || '')}`,
    `    ${xmlTag('Loc', emp.location || '')}`,
    `    ${xmlTag('SupervisorName', supName)}`,
    `    ${xmlTag('RequestDate', formatDDMMYYYY(cr.created_at))}`,
    `    ${xmlTag('RequiredbyDate', formatDDMMYYYY(cr.expected_date))}`,
    `    ${xmlTag('RequestType', cr.request_type || 'CAPEX')}`,
    `    ${xmlTag('AssetName', cr.asset_name || '')}`,
    `    ${xmlTag('ApprAmount', cr.approve_amount || cr.amount_ext_gst || 0)}`,
    `    ${xmlTag('Specification', cr.asset_description || '')}`,
    `    ${xmlTag('Justification', cr.asset_justification || '')}`,
    `    ${xmlTag('Alt_ven_1', cr.sap_vender_code1 || '')}`,
    `    ${xmlTag('Alt_ven_2', cr.sap_vender_code2 || '')}`,
    `    ${xmlTag('Alt_ven_3', cr.sap_vender_code3 || '')}`,
    `    ${xmlTag('BudgetType', budgetTypeName)}`,
    `    ${xmlTag('SUP_Comment', cr.supervisor_comment || '')}`,
    `    ${xmlTag('BUD_OWNER_Comment', cr.budget_owner_comment || '')}`,
    `    ${xmlTag('CFO_Comment', cr.cfo_comment || '')}`,
    `    ${xmlTag('CMD_Comment', cr.cmd_comment || '')}`,
    '  </SanctionDtl>'
  ].join('\n');
}

/**
 * Generates SAP Outbound XML packet (GCPL_I_CARSASST_01.xml format) for a single request.
 * Called on Finance approval or on-demand via POST /api/sap/send.
 */
async function generateSAPAssetPacket(requestId) {
  const [rows] = await db.query('SELECT * FROM capex_request WHERE id = ? LIMIT 1', [requestId]);
  if (!rows.length) throw new Error('Request not found');
  const cr = rows[0];

  // Legacy rule: OPEX (budget_type = 3) does not generate SAP Fixed Asset creation XML
  if (Number(cr.budget_type) === 3 || String(cr.request_type || '').toUpperCase() === 'OPEX') {
    return { success: true, skipped: true, reason: 'OPEX request does not generate SAP asset XML' };
  }

  const block = await buildSanctionDtlXml(cr);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<CapexGen>\n${block}\n</CapexGen>\n`;

  const outboundDir = getSapExportDir();
  if (!fs.existsSync(outboundDir)) fs.mkdirSync(outboundDir, { recursive: true });

  const fileName = `GCPL_I_CARSASST_01_${cr.sanction_no || cr.capex_no}.xml`;
  fs.writeFileSync(path.join(outboundDir, fileName), xml, 'utf8');
  // Also write canonical GCPL_I_CARSASST_01.xml for SAP polling
  fs.writeFileSync(path.join(outboundDir, 'GCPL_I_CARSASST_01.xml'), xml, 'utf8');

  await db.query(
    "UPDATE capex_request SET gen_xml = 'Yes', sap_status = 'Sent', sap_packet_generated_at = NOW() WHERE id = ?",
    [requestId]
  );

  return { success: true, fileName, xml };
}

/**
 * Batch POST / Export to SAP — exact parity with legacy SendCapexRequest.php.
 * Exports all sanctioned non-OPEX requests where gen_xml = 'No' into GCPL_I_CARSASST_01.xml.
 */
async function exportPendingCapexToSAP({ dryRun = false } = {}) {
  const [rows] = await db.query(
    `SELECT * FROM capex_request
     WHERE sanction_no IS NOT NULL AND sanction_no != ''
       AND status IN ('SANCTION NUMBER GENERATED', 'Approved', 'Sanction number generated')
       AND COALESCE(budget_type, 1) != 3
       AND COALESCE(gen_xml, 'No') = 'No'
     ORDER BY id ASC`
  );

  if (!rows.length) {
    return { success: true, count: 0, xml: '<?xml version="1.0" encoding="UTF-8"?>\n<CapexGen></CapexGen>\n', message: 'No pending CAPEX requests to export to SAP' };
  }

  const blocks = [];
  for (const cr of rows) {
    blocks.push(await buildSanctionDtlXml(cr));
  }
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<CapexGen>\n${blocks.join('\n')}\n</CapexGen>\n`;

  if (!dryRun) {
    const outboundDir = getSapExportDir();
    if (!fs.existsSync(outboundDir)) fs.mkdirSync(outboundDir, { recursive: true });
    const targetFile = path.join(outboundDir, 'GCPL_I_CARSASST_01.xml');
    fs.writeFileSync(targetFile, xml, 'utf8');

    const ids = rows.map(r => r.id);
    await db.query(
      "UPDATE capex_request SET gen_xml = 'Yes', sap_status = 'Sent', sap_packet_generated_at = NOW() WHERE id IN (?)",
      [ids]
    );
  }

  return {
    success: true,
    count: rows.length,
    sanctionNos: rows.map(r => r.sanction_no),
    file: path.join(getSapExportDir(), 'GCPL_I_CARSASST_01.xml'),
    xml
  };
}

/**
 * Inbound SAP Asset Creation (GCPL_X_CARSASST_01.xml) — exact parity with legacy GetCapexRequestAssetCreation.php.
 */
async function importSAPAssetCreation(xmlText = null) {
  let sourceFile = null;
  if (!xmlText) {
    sourceFile = path.join(getSapImportDir(), 'GCPL_X_CARSASST_01.xml');
    if (!fs.existsSync(sourceFile)) {
      return { success: true, processed: 0, message: `File not found: ${sourceFile}` };
    }
    xmlText = fs.readFileSync(sourceFile, 'utf8');
  }

  const entries = parseXmlBlocks(xmlText, 'SanctionDtl');
  let updated = 0;
  const details = [];

  for (const crs of entries) {
    const sanctionNo = crs.SanctionNo;
    if (!sanctionNo) continue;

    const [rows] = await db.query('SELECT id, procurement FROM capex_request WHERE sanction_no = ? LIMIT 1', [sanctionNo]);
    if (!rows.length) continue;

    const reqRow = rows[0];
    const assetGenStatus = crs.AssetGenStatus || '';
    const assetNo = (crs.AssetNo || '').trim();
    const errorDesc = crs.ErrorDesc || null;

    let newStatus = null;
    if (assetGenStatus === 'Y') {
      newStatus = reqRow.procurement === 'N' ? 'COMPLETE' : 'ASSET CREATED';
    }

    await db.query(
      `UPDATE capex_request
       SET asset_generate_status = ?,
           asset_no = ?,
           asset_gen_error = ?,
           sap_status = ?,
           status = COALESCE(?, status),
           updated_at = NOW()
       WHERE id = ?`,
      [assetGenStatus, assetNo, errorDesc, assetGenStatus === 'Y' ? 'Asset Created' : 'Error', newStatus, reqRow.id]
    );
    updated++;
    details.push({ sanctionNo, assetNo, assetGenStatus, status: newStatus || 'unchanged' });
  }

  if (sourceFile && fs.existsSync(sourceFile)) {
    fs.unlinkSync(sourceFile);
  }

  return { success: true, processed: updated, details };
}

/**
 * Inbound SAP PO / GRN Status (GCPL_X_CARSASST_02.xml) — exact parity with legacy GetCapexRequestStatus.php.
 */
async function importSAPRequestStatus(xmlText = null) {
  let sourceFile = null;
  if (!xmlText) {
    sourceFile = path.join(getSapImportDir(), 'GCPL_X_CARSASST_02.xml');
    if (!fs.existsSync(sourceFile)) {
      return { success: true, processed: 0, message: `File not found: ${sourceFile}` };
    }
    xmlText = fs.readFileSync(sourceFile, 'utf8');
  }

  const entries = parseXmlBlocks(xmlText, 'SANCTION_DTL');
  let updated = 0;
  const details = [];

  for (const crs of entries) {
    const sanctionNo = crs.SANCTION_NO;
    const assetNo = (crs.ASSET_NO || '').trim();
    const sapStatus = crs.STATUS || '';
    if (!sanctionNo) continue;

    const [rows] = await db.query(
      'SELECT id FROM capex_request WHERE sanction_no = ? AND (? = "" OR asset_no = ?) LIMIT 1',
      [sanctionNo, assetNo, assetNo]
    );
    if (!rows.length) continue;

    let newStatus = null;
    if (sapStatus === 'PO Created') newStatus = 'PO CREATED';
    else if (sapStatus === 'GRN Done') newStatus = 'COMPLETE';

    await db.query(
      `UPDATE capex_request
       SET asset_generate_status = ?,
           sap_status = ?,
           status = COALESCE(?, status),
           updated_at = NOW()
       WHERE id = ?`,
      [sapStatus, sapStatus, newStatus, rows[0].id]
    );
    updated++;
    details.push({ sanctionNo, assetNo, sapStatus, status: newStatus || 'unchanged' });
  }

  if (sourceFile && fs.existsSync(sourceFile)) {
    fs.unlinkSync(sourceFile);
  }

  return { success: true, processed: updated, details };
}

/**
 * Inbound SAP Actual Cost (GCPL_X_CARSASST_03.xml) — exact parity with legacy GetCapexActual.php.
 */
async function importSAPActuals(xmlText = null) {
  let sourceFile = null;
  if (!xmlText) {
    sourceFile = path.join(getSapImportDir(), 'GCPL_X_CARSASST_03.xml');
    if (!fs.existsSync(sourceFile)) {
      return { success: true, processed: 0, message: `File not found: ${sourceFile}` };
    }
    xmlText = fs.readFileSync(sourceFile, 'utf8');
  }

  const entries = parseXmlBlocks(xmlText, 'SanctionDtl');
  let updated = 0;
  const details = [];

  for (const crs of entries) {
    const sanctionNo = crs.SanctionNo;
    const amount = Number(crs.Amount || 0);
    const createdOn = parseDDMMYYYY(crs.CreatedOn);
    if (!sanctionNo) continue;

    const [rows] = await db.query(
      'SELECT id, budget_allocation_id, actual_cost FROM capex_request WHERE sanction_no = ? AND asset_no IS NOT NULL LIMIT 1',
      [sanctionNo]
    );
    if (!rows.length) continue;

    const prevActual = Number(rows[0].actual_cost || 0);
    await db.query(
      `UPDATE capex_request
       SET actual_cost = ?, actual_created_at = COALESCE(?, actual_created_at), updated_at = NOW()
       WHERE id = ?`,
      [amount, createdOn, rows[0].id]
    );

    if (rows[0].budget_allocation_id) {
      const delta = amount - prevActual;
      await db.query(
        'UPDATE capex_allocation SET sap_actual_amount = COALESCE(sap_actual_amount, 0) + ?, updated_at = NOW() WHERE id = ?',
        [delta, rows[0].budget_allocation_id]
      );
    }

    updated++;
    details.push({ sanctionNo, amount, createdOn });
  }

  if (sourceFile && fs.existsSync(sourceFile)) {
    fs.unlinkSync(sourceFile);
  }

  return { success: true, processed: updated, details };
}

module.exports = {
  generateSAPAssetPacket,
  exportPendingCapexToSAP,
  importSAPAssetCreation,
  importSAPRequestStatus,
  importSAPActuals
};
