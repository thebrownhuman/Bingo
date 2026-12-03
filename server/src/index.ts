import { startServer } from './app';
import { installProcessHandlers } from './process.handlers';

const PORT = Number(process.env.PORT) || 3000;

startServer(PORT).then((server) => {
  installProcessHandlers(server);
  console.log(`Bingo Party server listening on port ${server.port}`);
  console.log('Other devices on the same WiFi can connect using this machine\'s LAN IP.');
});
