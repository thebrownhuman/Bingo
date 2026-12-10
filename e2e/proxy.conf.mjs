// Dev-server proxy for the e2e run: same routes as client/proxy.conf.json,
// pointed at the e2e API server (E2E_API_PORT, default 3100).
const target = `http://localhost:${process.env.E2E_API_PORT ?? 3100}`;

export default {
  '/bingo/api': {
    target,
    pathRewrite: { '^/bingo': '' },
    changeOrigin: false,
  },
  '/bingo/socket.io': {
    target,
    ws: true,
    changeOrigin: false,
  },
};
