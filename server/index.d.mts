import type http from 'node:http';
import type { WebSocketServer } from 'ws';

export function isLocalhostOrigin(origin?: string, hostHeader?: string): boolean;
export function isLoopbackAddress(addr?: string): boolean;

export interface ObsServerOptions {
  port?: number;
  distDir?: string;
  dataDir?: string;
}

export function createObsServer(options?: ObsServerOptions): {
  server: http.Server;
  wss: WebSocketServer;
  start: () => Promise<number>;
  close: () => Promise<void>;
};
