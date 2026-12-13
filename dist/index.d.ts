import { PluginDefinition, PluginRegistry } from 'openfox/plugin';

declare function register(registry: PluginRegistry): void;
declare function deactivate(): void;
declare const definition: PluginDefinition;

export { deactivate, definition as default, register };
