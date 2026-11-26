import fs from 'node:fs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const WINDOWS_DEFAULT_MONGOD = 'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe';

let replSet: MongoMemoryReplSet | null = null;
let usingExternalUri = false;

function resolveSystemBinary(): string | undefined {
  if (process.env.MONGOMS_SYSTEM_BINARY) {
    return process.env.MONGOMS_SYSTEM_BINARY;
  }
  if (process.platform === 'win32' && fs.existsSync(WINDOWS_DEFAULT_MONGOD)) {
    return WINDOWS_DEFAULT_MONGOD;
  }
  return undefined;
}

export async function startTestDb(): Promise<string> {
  if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
    return mongoose.connection.host;
  }

  if (process.env.TEST_MONGODB_URI) {
    usingExternalUri = true;
    await mongoose.connect(process.env.TEST_MONGODB_URI, {
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 5000,
    });
    await syncTestIndexes();
    return process.env.TEST_MONGODB_URI;
  }

  const systemBinary = resolveSystemBinary();

  try {
    replSet = await MongoMemoryReplSet.create({
      replSet: {
        name: 'rs0',
        count: 1,
        storageEngine: 'wiredTiger',
      },
      ...(systemBinary ? { binary: { systemBinary, version: '8.2.1' } } : {}),
    });
  } catch (err) {
    if (!systemBinary) {
      throw err;
    }
    // Retry with downloaded binary if system binary failed
    replSet = await MongoMemoryReplSet.create({
      replSet: {
        name: 'rs0',
        count: 1,
        storageEngine: 'wiredTiger',
      },
    });
  }

  const uri = replSet.getUri('saas_booking_test');
  await mongoose.connect(uri, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 10_000,
  });
  await syncTestIndexes();
  return uri;
}

export async function syncTestIndexes(): Promise<void> {
  const models = Object.values(mongoose.models);
  await Promise.all(models.map((m) => m.createIndexes()));
}

export async function clearTestDb(): Promise<void> {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) return;
  const collections = Object.values(mongoose.connection.collections);
  await Promise.all(collections.map((col) => col.deleteMany({})));
}

export async function stopTestDb(): Promise<void> {
  if (
    usingExternalUri &&
    mongoose.connection.readyState === mongoose.ConnectionStates.connected &&
    mongoose.connection.db
  ) {
    await mongoose.connection.db.dropDatabase();
  }
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
  if (replSet) {
    await replSet.stop({ doCleanup: true, force: true });
    replSet = null;
  }
}
