import { createApp } from './app.js';
import { env } from './config/env.js';

const app = createApp({ attachNotFound: true });

app.listen(env.PORT, '0.0.0.0', () => {
  console.log(
    `RouteWise Bengaluru backend running on http://localhost:${env.PORT} (${env.NODE_ENV})`,
  );
  console.log(`Health endpoint: http://localhost:${env.PORT}/api/health`);
});
