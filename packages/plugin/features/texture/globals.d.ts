/** The parts of Blockbench's API that only this feature uses. */
declare const TextureLayer: { new (data: object, texture: BB.Texture, uuid?: string): any };
declare const updateInterfacePanels: () => void;
declare const BARS: { updateConditions(): void };
