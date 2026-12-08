const fs = require('fs');
const http = require('http');
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const { Server } = require('socket.io');

const config = require('./config/config');
const connectDB = require('./config/db');
const routes = require('./routes');
const { errorHandler } = require('./middleware/errorMiddleware');
const { upload, uploadDir } = require('./middleware/uploadMiddleware');
const { initSocket } = require('./services/socketService');
const { startSlotScheduler } = require('./services/slotScheduler');
const { initCrashEngine } = require('./services/crashEngine');
const { initRouletteEngine } = require('./services/rouletteEngine');
const { startColorScheduler } = require('./services/colorEngine');
const { startKeepAliveCron, stopKeepAliveCron } = require('./services/keepAliveService');
const seedDefaultData = require('./utils/seedAdmin');

const app = express();
const server = http.createServer(app);

// Trust reverse-proxy headers (X-Forwarded-*) so request-derived URLs are correct
// behind Vercel/nginx/load balancers.
app.set('trust proxy', true);

// Initialize Socket.IO
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
  }
});
initSocket(io);

// Bulletproof CORS Configuration (handles trailing slashes, Vercel preview domains, and localhost)
const clientOrigins = [
  config.clientUrl,
  'https://sopersonal.codehubtechnologies.co.in/',
  'http://localhost:5173',
  'http://10.102.68.215:5173',
  'http://192.168.0.104:5173/',
  'http://localhost:3000',
  'http://localhost:5005',
  'https://digi-fe.vercel.app'
].filter(Boolean).map(u => u.replace(/\/+$/, ''));

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser requests (mobile apps, curl, Postman, server-to-server)
    if (!origin) return callback(null, true);

    const cleanOrigin = origin.replace(/\/+$/, '');

    // Allow configured origins, localhost, or any *.vercel.app deployment
    if (
      clientOrigins.includes('*') ||
      clientOrigins.includes(cleanOrigin) ||
      cleanOrigin.includes('localhost') ||
      cleanOrigin.includes('127.0.0.1') ||
      cleanOrigin.endsWith('.vercel.app')
    ) {
      return callback(null, true);
    }

    // Fallback: allow to avoid breaking production
    return callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  optionsSuccessStatus: 200
};

// Global Middlewares
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
if (fs.existsSync(uploadDir)) {
  app.use('/uploads', express.static(uploadDir));
}
app.use(upload.any());
if (config.nodeEnv === 'development') {
  app.use(morgan('dev'));
}

// Mount API routes
app.use('/api/v1', routes);

// 404 Handler for undefined routes
app.use((req, res, next) => {
  res.status(404).json({
    success: false,
    statusCode: 404,
    message: `Cannot ${req.method} ${req.originalUrl}`
  });
});

// Global Central Error Handler
app.use(errorHandler);

// Bootstrap Server
const startServer = async () => {
  try {
    // 1. Connect MongoDB
    await connectDB();

    // 2. Seed Admin & Configurations
    await seedDefaultData();

    // 3. Start 15-Second Slot Scheduler Engine (Single & Double Digit)
    startSlotScheduler();

    // 4. Start Independent Real-Time Aviator / Crash Engine
    initCrashEngine();

    // 5. Start Dedicated 30-Second European Roulette Engine (0-36 pockets)
    initRouletteEngine();

    // 6. Start Dedicated 30-Second Color Prediction Engine (Wingo / Parity)
    startColorScheduler();

    // 7. Listen on PORT with Graceful Port Handling (0.0.0.0 for Docker / Cloudflare Containers)
    server.listen(config.port, '0.0.0.0', () => {
      console.log(`===============================================`);
      console.log(`🚀 Digit Game Backend Server Running!`);
      console.log(`📡 URL: http://localhost:${config.port}`);
      console.log(`🕹️ Environment: ${config.nodeEnv}`);
      console.log(`🔌 WebSockets & Slot Scheduler Active`);
      console.log(`===============================================`);
      startKeepAliveCron();
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`\n❌ [PORT CONFLICT] Port ${config.port} is already in use by another running process.`);
        console.error(`👉 Another instance of DigiGames backend is already running on port ${config.port}.\n`);
        process.exit(1);
      } else {
        console.error('[Server Error]:', err.message);
        process.exit(1);
      }
    });

    // Graceful Shutdown: release port immediately on nodemon restart (SIGUSR2) or exit (SIGINT/SIGTERM)
    const gracefulShutdown = () => {
      stopKeepAliveCron();
      server.close(() => {
        process.exit(0);
      });
    };
    process.on('SIGTERM', gracefulShutdown);
    process.on('SIGINT', gracefulShutdown);
    process.once('SIGUSR2', () => {
      stopKeepAliveCron();
      server.close(() => {
        process.kill(process.pid, 'SIGUSR2');
      });
    });
  } catch (error) {
    console.error(`[Server Error] Startup failed: ${error.message}`);
    process.exit(1);
  }
};

startServer();
