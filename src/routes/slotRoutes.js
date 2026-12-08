const express = require('express');
const { getCurrentSlot, getSlotHistory, getSlotById } = require('../controllers/slotController');

const router = express.Router();

router.get('/current', getCurrentSlot);
router.get('/history', getSlotHistory);
router.get('/:id', getSlotById);

module.exports = router;
