import type http from 'node:http';
import type { WebSocketServer } from 'ws';

export function isLocalhostOrigin(origin?: string, hostHeader?: string): boolean;
export function isLoopbackAddress(addr?: string): boolean;

export interface ObsServerRateLimits {
  createRoomPerMin?: number;
  authFailPerMin?: number;
  writePerMin?: number;
  heavyWritePerMin?: number;
  readPerMin?: number;
  wsMsgPerSec?: number;
}

export interface ObsServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
  dataDir?: string;
  requireKeys?: boolean;
  requireHttps?: boolean;
  maxRooms?: number;
  maxControlsPerRoom?: number;
  maxOverlaysPerRoom?: number;
  rateLimits?: ObsServerRateLimits;
}

export function createObsServer(options?: ObsServerOptions): {
  server: http.Server;
  wss: WebSocketServer;
  start: () => Promise<number>;
  close: () => Promise<void>;
};
