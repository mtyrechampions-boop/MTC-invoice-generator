export declare const PRODUCTION_DB_NAME: 'mtc_invoice_generator';
export declare const LOCAL_DB_NAME: 'mtc_invoice_generator_local';
export declare const LOCAL_DEFAULT_URI: string;

export declare function extractUriDbName(uri: string): string | null;
export declare function extractUriHosts(uri: string): string[];
export declare function isLoopbackMongoUri(uri: string): boolean;
export declare function isAtlasMongoUri(uri: string): boolean;
export declare function validateLocalDevDatabaseConfig(input: {
  uri?: string | null;
  dbName?: string | null;
}): { uri: string; dbName: string };
export declare function validateAtlasDevDatabaseConfig(input: {
  uri?: string | null;
  dbName?: string | null;
  expectedHost?: string | null;
}): { uri: string; dbName: string };
