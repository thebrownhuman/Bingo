import { startServer } from './app';

const PORT = Number(process.env.PORT) || 3000;

startServer(PORT).then(({ port }) => {
  console.log(`Bingo Party server listening on port ${port}`);
  console.log('Other devices on the same WiFi can connect using this machine\'s LAN IP.');
});
