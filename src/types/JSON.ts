type JsonValue = string | number | boolean | null | JsonArray | JsonObject

export type JsonObject = { [x: string]: JsonValue }
type JsonArray = Array<JsonValue>
