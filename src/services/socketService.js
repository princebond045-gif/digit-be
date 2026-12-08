let ioInstance = null;

const getOnlineCount = () => {
  return ioInstance ? ioInstance.of('/').sockets.size : 0;
};

const initSocket = (io) => {
  ioInstance = io;

  io.on('connection', (socket) => {
    // Broadcast live connected clients count
    io.emit('online_users_count', { count: getOnlineCount() });

    // Join user room for private wallet/bet events
    socket.on('join_user', (userId) => {
      if (userId) {
        socket.join(`user_${userId}`);
      }
    });

    // Join admin room for real-time live bet stream
    socket.on('join_admin', () => {
      socket.join('admin_room');
    });

    socket.on('disconnect', () => {
      io.emit('online_users_count', { count: getOnlineCount() });
    });
  });

  return ioInstance;
};

const getSocket = () => {
  return ioInstance;
};

// Real-time helper emitters (always attach serverTime for high-precision client sync)
const emitNewBet = (betData) => {
  if (ioInstance) {
    ioInstance.to('admin_room').emit('new_bet', betData);
  }
};

const emitSlotStarted = (slotData) => {
  if (ioInstance) {
    const payload = slotData?.toObject ? slotData.toObject() : { ...slotData };
    payload.serverTime = new Date();
    ioInstance.emit('slot_started', payload);
  }
};

const emitSlotClosed = (slotData) => {
  if (ioInstance) {
    const payload = slotData?.toObject ? slotData.toObject() : { ...slotData };
    payload.serverTime = new Date();
    ioInstance.emit('slot_closed', payload);
  }
};

const emitWinnerDeclared = (data) => {
  if (ioInstance) {
    ioInstance.emit('winner_declared', { ...data, serverTime: new Date() });
  }
};

// Dedicated Roulette Socket Emitters
const emitRouletteStarted = (roundData) => {
  if (ioInstance) {
    const payload = roundData?.toObject ? roundData.toObject() : { ...roundData };
    payload.serverTime = new Date();
    ioInstance.emit('roulette_started', payload);
  }
};

const emitRouletteClosed = (roundData) => {
  if (ioInstance) {
    const payload = roundData?.toObject ? roundData.toObject() : { ...roundData };
    payload.serverTime = new Date();
    ioInstance.emit('roulette_closed', payload);
  }
};

const emitRouletteSpin = (spinData) => {
  if (ioInstance) {
    ioInstance.emit('roulette_spin', { ...spinData, serverTime: new Date() });
  }
};

const emitRouletteWinner = (winnerData) => {
  if (ioInstance) {
    ioInstance.emit('roulette_winner', { ...winnerData, serverTime: new Date() });
  }
};

// Dedicated Color Prediction Socket Emitters
const emitColorStarted = (roundData) => {
  if (ioInstance) {
    const payload = roundData?.toObject ? roundData.toObject() : { ...roundData };
    payload.serverTime = new Date();
    ioInstance.emit('color_started', payload);
  }
};

const emitColorClosed = (roundData) => {
  if (ioInstance) {
    const payload = roundData?.toObject ? roundData.toObject() : { ...roundData };
    payload.serverTime = new Date();
    ioInstance.emit('color_closed', payload);
  }
};

const emitColorWinner = (winnerData) => {
  if (ioInstance) {
    ioInstance.emit('color_winner', { ...winnerData, serverTime: new Date() });
  }
};

const emitWalletUpdate = (userId, newBalance, transaction) => {
  if (ioInstance) {
    ioInstance.to(`user_${userId}`).emit('wallet_updated', {
      walletBalance: newBalance,
      transaction,
      serverTime: new Date()
    });
  }
};

const emitReferralCommission = (userId, payload) => {
  if (ioInstance) {
    ioInstance.to(`user_${userId}`).emit('referral_commission', {
      ...payload,
      serverTime: new Date()
    });
  }
};

const emitReferralJoined = (referrerId, payload) => {
  if (ioInstance) {
    ioInstance.to(`user_${referrerId}`).emit('referral_joined', {
      ...payload,
      serverTime: new Date()
    });
  }
};

const emitAdminAlert = (payload) => {
  if (ioInstance) {
    ioInstance.to('admin_room').emit('admin_alert', {
      ...payload,
      serverTime: new Date()
    });
  }
};

module.exports = {
  initSocket,
  getSocket,
  getOnlineCount,
  emitNewBet,
  emitSlotStarted,
  emitSlotClosed,
  emitWinnerDeclared,
  emitRouletteStarted,
  emitRouletteClosed,
  emitRouletteSpin,
  emitRouletteWinner,
  emitColorStarted,
  emitColorClosed,
  emitColorWinner,
  emitWalletUpdate,
  emitReferralCommission,
  emitReferralJoined,
  emitAdminAlert
};
