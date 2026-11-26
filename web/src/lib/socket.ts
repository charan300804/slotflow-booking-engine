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

  if (activeSocket && activeToken === token) {
    if (!activeSocket.connected) {
      activeSocket.connect();
    }
    return activeSocket;
  }

  if (activeSocket) {
    activeSocket.disconnect();
    activeSocket = null;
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
    void queryClient.invalidateQueries({ queryKey: ['availability'] });
    void queryClient.invalidateQueries({ queryKey: ['bookings'] });
  };

  socket.io.on('reconnect', handleReconnect);
  return () => {
    socket.io.off('reconnect', handleReconnect);
  };
}
