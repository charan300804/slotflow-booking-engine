process.env.NODE_ENV ??= 'test';

async function main(): Promise<void> {
  const { registerAllOpenApi } = await import('../src/app');
  const { generateOpenApiDocument } = await import('../src/core/http');

  registerAllOpenApi();
  const document = generateOpenApiDocument();
  if (document.openapi !== '3.1.0') {
    throw new Error(`Expected OpenAPI 3.1.0, received ${document.openapi}`);
  }

  const paths = Object.keys(document.paths ?? {});
  const requiredPaths = ['/health', '/ready', '/auth/register', '/auth/login', '/t', '/tenants'];
  for (const requiredPath of requiredPaths) {
    if (!paths.includes(requiredPath)) {
      throw new Error(`Expected OpenAPI path "${requiredPath}" to be registered`);
    }
  }

  const serialized = JSON.stringify(document);
  if (serialized.length === 0) {
    throw new Error('Generated OpenAPI document is empty');
  }

  console.log(`OpenAPI check passed (${document.openapi}, ${paths.length} paths)`);
}

main().catch((err: unknown) => {
  console.error('OpenAPI check failed:', err);
  process.exit(1);
});
