import { loadToken } from './token.mjs';
console.log(`Base URL: http://127.0.0.1:${process.env.BRIDGE_PORT || 8787}/v1\nAPI key:  hive-${loadToken()}\nModel:    claude`);
