import type { QueryClient } from '@tanstack/react-query';
import { io, type Socket } from 'socket.io-client';
import { getAccessToken } from './api';

export interface SocketAckResponse {
  ok: boolean;
  room?: string;
  error?: 'UNAUTHORIZED' | 'FORBIDDEN' | 'INVALID_INPUT' | 'NOT_FOUND' | 'INTERNAL_ERROR';
}

export interface ConnectSocketOptions {
  token?: string | null;
  onReconnect?: () => void;
}

let activeSocket: Socket | null = null;
let activeToken: string | null = null;

export function updateSocketAuthToken(token: string | null): void {
  activeToken = token;
  if (!activeSocket) {
    return;
  }

  activeSocket.auth = token ? { token } : {};
  if (token && !activeSocket.connected) {
    activeSocket.connect();
  }
}

export function createSocketClient(options: ConnectSocketOptions = {}): Socket {
  const token = options.token ?? getAccessToken();
  const socketUrl = (import.meta.env.VITE_SOCKET_URL as string | undefined) || undefined;

  const socket = io(socketUrl, {
    auth: token ? { token } : undefined,
    withCredentials: true,
    transports: ['websocket', 'polling'],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1000,
  });

  socket.io.on('reconnect_attempt', () => {
    const latestToken = options.token ?? getAccessToken();
    if (latestToken && latestToken !== activeToken) {
      activeToken = latestToken;
      socket.auth = { token: latestToken };
    }
  });

  if (options.onReconnect) {
    socket.io.on('reconnect', () => {
      options.onReconnect?.();
    });
  }

  return socket;
}

export function getOrCreateSocket(options: ConnectSocketOptions = {}): Socket | null {
  const token = options.token ?? getAccessToken();
  if (!token) {
    return null;
  }

  if (activeSocket) {
    if (activeToken !== token) {
      updateSocketAuthToken(token);
    } else if (!activeSocket.connected) {
      activeSocket.connect();
    }
    return activeSocket;
  }

  activeToken = token;
  activeSocket = createSocketClient({ ...options, token });
  return activeSocket;
}

export function disconnectSocket(): void {
  if (activeSocket) {
    activeSocket.disconnect();
    activeSocket = null;
  }
  activeToken = null;
}

export function bindSocketReconnectInvalidation(
  socket: Socket,
  queryClient: QueryClient,
): () => void {
  const handleReconnect = () => {
    const latestToken = getAccessToken();
    if (latestToken && latestToken !== activeToken) {
      updateSocketAuthToken(latestToken);
    }
    void queryClient.invalidateQueries({ queryKey: ['availability'] });
    void queryClient.invalidateQueries({ queryKey: ['bookings'] });
  };

  socket.io.on('reconnect', handleReconnect);
  return () => {
    socket.io.off('reconnect', handleReconnect);
  };
}
