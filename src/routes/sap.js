const express = require('express');
const { authMiddleware, cfoOrAdmin } = require('../middleware/auth');
const {
  generateSAPAssetPacket,
  exportPendingCapexToSAP,
  importSAPAssetCreation,
  importSAPRequestStatus,
  importSAPActuals
} = require('../services/sapService');

const router = express.Router();
router.use(authMiddleware, cfoOrAdmin);

/**
 * GET /api/sap/export
 * Preview / download pending sanctioned CAPEX requests in legacy GCPL_I_CARSASST_01.xml format.
 * Query: ?format=json (returns JSON summary + XML) or default application/xml.
 */
router.get('/export', async (req, res) => {
  try {
    const result = await exportPendingCapexToSAP({ dryRun: true });
    if (req.query.format === 'json') {
      return res.json(result);
    }
    res.set('Content-Type', 'application/xml; charset=utf-8');
    res.set('Content-Disposition', 'inline; filename="GCPL_I_CARSASST_01.xml"');
    res.send(result.xml);
  } catch (err) {
    console.error('[SAP Export GET Error]:', err);
    res.status(500).json({ success: false, message: 'Failed to generate SAP export XML' });
  }
});

/**
 * POST /api/sap/send
 * Writes GCPL_I_CARSASST_01.xml to SAP_EXPORT_DIR and marks gen_xml = 'Yes'.
 * Body: { request_id?: number } (omit to batch-send all pending sanctioned CAPEX requests).
 */
router.post('/send', async (req, res) => {
  try {
    const { request_id } = req.body || {};
    const result = request_id
      ? await generateSAPAssetPacket(Number(request_id))
      : await exportPendingCapexToSAP({ dryRun: false });
    res.json(result);
  } catch (err) {
    console.error('[SAP Send POST Error]:', err);
    res.status(500).json({ success: false, message: err.message || 'Failed to export SAP XML' });
  }
});

/**
 * POST /api/sap/import/asset-creation
 * Processes GCPL_X_CARSASST_01.xml from SAP_IMPORT_DIR or posted { xml } payload.
 */
router.post('/import/asset-creation', async (req, res) => {
  try {
    const xmlText = typeof req.body === 'string' ? req.body : (req.body?.xml || null);
    const result = await importSAPAssetCreation(xmlText);
    res.json(result);
  } catch (err) {
    console.error('[SAP Import Asset Creation Error]:', err);
    res.status(500).json({ success: false, message: 'Failed to process SAP asset creation XML' });
  }
});

/**
 * POST /api/sap/import/status
 * Processes GCPL_X_CARSASST_02.xml (PO Created / GRN Done) from SAP_IMPORT_DIR or posted { xml } payload.
 */
router.post('/import/status', async (req, res) => {
  try {
    const xmlText = typeof req.body === 'string' ? req.body : (req.body?.xml || null);
    const result = await importSAPRequestStatus(xmlText);
    res.json(result);
  } catch (err) {
    console.error('[SAP Import Status Error]:', err);
    res.status(500).json({ success: false, message: 'Failed to process SAP status XML' });
  }
});

/**
 * POST /api/sap/import/actuals
 * Processes GCPL_X_CARSASST_03.xml (SAP Actual Cost) from SAP_IMPORT_DIR or posted { xml } payload.
 */
router.post('/import/actuals', async (req, res) => {
  try {
    const xmlText = typeof req.body === 'string' ? req.body : (req.body?.xml || null);
    const result = await importSAPActuals(xmlText);
    res.json(result);
  } catch (err) {
    console.error('[SAP Import Actuals Error]:', err);
    res.status(500).json({ success: false, message: 'Failed to process SAP actuals XML' });
  }
});

/**
 * POST /api/sap/sync-all
 * Runs outbound Export (01) + inbound Imports (01, 02, 03) in sequence.
 */
router.post('/sync-all', async (req, res) => {
  try {
    const exported = await exportPendingCapexToSAP({ dryRun: false });
    const assetCreation = await importSAPAssetCreation();
    const statusUpdate = await importSAPRequestStatus();
    const actuals = await importSAPActuals();
    res.json({ success: true, exported, assetCreation, statusUpdate, actuals });
  } catch (err) {
    console.error('[SAP Sync All Error]:', err);
    res.status(500).json({ success: false, message: 'SAP sync failed' });
  }
});

module.exports = router;
