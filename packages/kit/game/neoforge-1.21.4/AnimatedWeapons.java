package com.example.yourmod.client; // <- the package this file lies in

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.blaze3d.vertex.DefaultVertexFormat;
import com.mojang.blaze3d.vertex.PoseStack;
import com.mojang.blaze3d.vertex.VertexConsumer;
import com.mojang.blaze3d.vertex.VertexFormat;
import java.io.Reader;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.Util;
import net.minecraft.util.Mth;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.model.PlayerModel;
import net.minecraft.client.model.geom.ModelPart;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.AbstractClientPlayer;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.client.renderer.LightTexture;
import net.minecraft.client.renderer.MultiBufferSource;
import net.minecraft.client.renderer.RenderType;
import net.minecraft.client.renderer.block.model.ItemTransform;
import net.minecraft.client.renderer.block.model.ItemTransforms;
import net.minecraft.client.renderer.entity.ItemRenderer;
import net.minecraft.client.renderer.entity.player.PlayerRenderer;
import net.minecraft.client.renderer.texture.OverlayTexture;
import net.minecraft.client.resources.model.BakedModel;
import net.minecraft.client.renderer.entity.state.PlayerRenderState;
import net.minecraft.client.renderer.item.ItemModel;
import net.minecraft.client.renderer.item.ItemModelResolver;
import net.minecraft.client.renderer.item.ItemStackRenderState;
import net.minecraft.client.renderer.special.SpecialModelRenderer;
import net.minecraft.client.renderer.block.model.BakedQuad;
import net.minecraft.client.renderer.texture.SimpleTexture;
import net.minecraft.client.renderer.texture.TextureAtlasSprite;
import net.minecraft.client.renderer.texture.TextureContents;
import net.minecraft.client.renderer.texture.TextureManager;
import net.minecraft.core.Direction;
import net.minecraft.util.RandomSource;
import net.minecraft.util.TriState;
import net.minecraft.world.entity.player.PlayerModelPart;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.HumanoidArm;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemDisplayContext;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.entity.Pose;
import net.minecraft.world.phys.Vec3;
import net.minecraft.client.resources.PlayerSkin;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.SubscribeEvent;
import net.neoforged.fml.ModList;
import net.neoforged.fml.common.EventBusSubscriber;
import net.neoforged.neoforge.client.event.ClientTickEvent;
import net.neoforged.neoforge.client.event.ModelEvent;
import net.neoforged.neoforge.client.event.RegisterKeyMappingsEvent;
import net.neoforged.neoforge.client.event.RenderHandEvent;
import net.neoforged.neoforge.client.event.InputEvent;
import net.neoforged.neoforge.client.event.RenderPlayerEvent;
import net.neoforged.neoforge.client.extensions.common.IClientItemExtensions;
import net.neoforged.neoforge.client.extensions.common.RegisterClientExtensionsEvent;
import org.joml.Matrix3f;
import org.joml.Matrix4f;
import org.joml.Quaternionf;
import org.joml.Vector3f;
import org.lwjgl.glfw.GLFW;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Animated weapons without GeckoLib, for NeoForge 1.21.4. This one file is all the code there is.
 *
 * An item is drawn by this file when assets/(mod id)/animated_weapons/(item id)/weapon.json exists in the same mod.
 * Nothing has to be added to the item, and no json of its own is needed, neither in items nor in models/item. If there is one it doesn't matter.
 * It plays the idle clip all the time and the swing clip when whoever holds the item swings.
 * A weapon with a "stance" lives in a sheath in the player's left hand: a click draws and cuts, more clicks go on cutting, after a while it goes back into the sheath.
 * A weapon with an "inspect" clip also shows it in first person, with both arms: after INSPECT_AFTER seconds of rest, or at a key (N, see Controls).
 */
@SuppressWarnings("removal") // the newest 21.4 finds out the bus by itself, the older ones want to be told
@EventBusSubscriber(bus = EventBusSubscriber.Bus.MOD, value = Dist.CLIENT)
public final class AnimatedWeapons {
    private static final String FOLDER = "animated_weapons";
    /** milliseconds of the soft change from idle into a swing, from one swing into the next, and back to idle */
    private static final float INTO_SWING = 70, NEXT_SWING = 220, OUT_OF_SWING = 160;
    /** seconds without moving, looking round, hitting or using until the inspect clip starts by itself, and until it starts once more when still nothing was done. 0: never by itself */
    private static final int INSPECT_AFTER = 10, INSPECT_AGAIN = 60;
    /** milliseconds of the soft change into the inspect clip and out of it */
    private static final float INTO_INSPECT = 150, OUT_OF_INSPECT = 180;
    private static final Logger LOG = LoggerFactory.getLogger("AnimatedWeapons");

    private static final Map<Item, ResourceLocation> ITEMS = new HashMap<>();
    private static final Map<Item, Slot> LOADED = new ConcurrentHashMap<>();
    private static final IClientItemExtensions EXTENSIONS = new IClientItemExtensions() {

        /** In first person the game waves the arm out of the picture on every hit and lowers it until the next one is ready. The weapon has a swing of its own, so the arm holds still for it. */
        @Override public boolean applyForgeHandTransform(PoseStack pose, LocalPlayer player, HumanoidArm arm, ItemStack stack, float partialTick, float equip, float swing) {
            boolean left = arm == HumanoidArm.LEFT; Weapon weapon = weapon(stack.getItem());
            boolean main = player.getMainArm() == arm;
            if (main) Inspect.base = null;
            if (main && weapon != null && weapon.stance != null) {
                Inspect.remember(pose.last(), player.getMainHandItem().getItem() == stack.getItem() ? 0 : equip); // it is being put away
                pose.translate((left ? -1 : 1) * .56F, -.52F, -.72F);
                return true;
            }
            boolean inspected = weapon != null && main && Inspect.weight(weapon, Util.getMillis()) > 0;
            if (weapon == null || !inspected && (swing(weapon, left) == null || player.isAutoSpinAttack() || player.isUsingItem() && player.getUsedItemHand() == (main ? InteractionHand.MAIN_HAND : InteractionHand.OFF_HAND))) return false;
            long now = Util.getMillis(); Hand hand = hand(weapon, player, left, now);
            float lowered = .6F * equip * (hand.start >= 0 ? 0 : Math.min(1, (now - hand.ended) / 300F));
            if (inspected) Inspect.remember(pose.last(), lowered);
            pose.translate((left ? -1 : 1) * .56F, -.52F - lowered, -.72F);
            return true;
        }
    };

    private AnimatedWeapons() {}

    // ---------------------------------------------------------------- hooking into the game

    /** the items of this mod that have a weapon folder */
    private static synchronized Map<Item, ResourceLocation> items() {
        if (!ITEMS.isEmpty()) return ITEMS;
        String self = AnimatedWeapons.class.getName().replace('.', '/') + ".class";
        Map<String, Boolean> mine = new HashMap<>();
        for (ResourceLocation id : BuiltInRegistries.ITEM.keySet()) {
            if (!mine.computeIfAbsent(id.getNamespace(), mod -> has(mod, self) && has(mod, "assets/" + mod + "/" + FOLDER))) continue;
            if (has(id.getNamespace(), "assets/" + id.getNamespace() + "/" + FOLDER + "/" + id.getPath() + "/weapon.json")) ITEMS.put(item(id), id);
        }
        if (ITEMS.isEmpty()) LOG.warn("No animated weapon found. The folder has to be assets/<mod id>/{}/<item id>/ with weapon.json and texture.png in it", FOLDER);
        else LOG.info("Animated weapons: {}", ITEMS.values());
        return ITEMS;
    }

    private static Item item(ResourceLocation id) { return BuiltInRegistries.ITEM.getValue(id); }

    private static boolean has(String mod, String path) {
        var info = ModList.get().getModFileById(mod);
        return info != null && Files.exists(info.getFile().findResource(path.split("/")));
    }

    @SubscribeEvent
    public static void onExtensions(RegisterClientExtensionsEvent event) {
        for (Item item : items().keySet()) if (!event.isItemRegistered(item)) event.registerItem(EXTENSIONS, item);
    }

    @SubscribeEvent
    public static void onModels(ModelEvent.ModifyBakingResult event) {
        LOADED.clear(); // resources were reloaded
        items().forEach((item, id) -> {
            event.getBakingResult().itemStackModels().compute(id, (key, model) -> new Model(model, item)); // whether assets/<mod id>/items/<item id>.json is there or not
        });
    }

    /** only for an item class that wants to hand over the renderer itself */
    public static IClientItemExtensions extensions() { return EXTENSIONS; }

    /** what is to be drawn, noted when the game asks for the item's model: the item and who holds it */
    private record Shown(ItemStack stack, LivingEntity holder) {}

    /** takes the place of the item's own model: brings the positions in hand, inventory and so on, and hands the drawing to the renderer below */
    private static final class Model implements ItemModel, BakedModel {
        private final ItemModel old; private final Item item; private TextureAtlasSprite crumbs;

        Model(ItemModel old, Item item) { this.old = old; this.item = item; }

        @Override public void update(ItemStackRenderState state, ItemStack stack, ItemModelResolver resolver, ItemDisplayContext context, ClientLevel level, LivingEntity entity, int seed) {
            if (weapon(item) == null) return;
            if (crumbs == null) { // when it breaks, the bits that fly about have the paint of the item's own model
                ItemStackRenderState plain = new ItemStackRenderState(); if (old != null) old.update(plain, stack, resolver, context, level, entity, seed);
                crumbs = plain.pickParticleIcon(RandomSource.create()); if (crumbs == null) crumbs = Minecraft.getInstance().getModelManager().getMissingModel().getParticleIcon();
            }
            ItemStackRenderState.LayerRenderState layer = state.newLayer();
            if (stack.hasFoil()) layer.setFoilType(ItemStackRenderState.FoilType.STANDARD);
            layer.setupSpecialModel(Renderer.get(), new Shown(stack, entity), this);
        }

        @Override public List<BakedQuad> getQuads(BlockState state, Direction side, RandomSource random) { return List.of(); }
        @Override public boolean useAmbientOcclusion() { return false; }
        @Override public boolean isGui3d() { return true; }
        @Override public boolean usesBlockLight() { return true; }
        @Override public TextureAtlasSprite getParticleIcon() { return crumbs; }
        @Override public ItemTransforms getTransforms() {
            Weapon weapon = weapon(item);
            return weapon == null ? ItemTransforms.NO_TRANSFORMS : weapon.transforms;
        }
    }

    // ---------------------------------------------------------------- loading, in the background when a weapon is seen first

    private static final class Slot { CompletableFuture<Weapon> weapon; CompletableFuture<?> texture; }

    /** null while it is loading, or when its files are broken */
    private static Weapon weapon(Item item) {
        Slot slot = LOADED.get(item);
        if (slot == null) {
            ResourceLocation id = ITEMS.get(item);
            if (id == null) return null;
            slot = new Slot();
            slot.weapon = CompletableFuture.supplyAsync(() -> read(id), Util.backgroundExecutor());
            slot.texture = paint(file(id, "texture.png"));
            LOADED.put(item, slot);
        }
        return slot.weapon.isDone() && slot.texture.isDone() ? slot.weapon.getNow(null) : null;
    }

    private static final java.util.Set<ResourceLocation> PAINTED = new java.util.HashSet<>();

    /** reads the picture in the background, then hands it to the graphics card. Later on, when resources are reloaded, the game reads it anew by itself */
    private static CompletableFuture<?> paint(ResourceLocation file) {
        if (!PAINTED.add(file)) return CompletableFuture.completedFuture(null);
        Minecraft mc = Minecraft.getInstance(); SimpleTexture texture = new SimpleTexture(file);
        return CompletableFuture.supplyAsync(() -> {
            try { return texture.loadContents(mc.getResourceManager()); } catch (java.io.IOException e) { throw new java.io.UncheckedIOException(e); }
        }, Util.backgroundExecutor()).thenAcceptAsync(picture -> { texture.apply(picture); mc.getTextureManager().register(file, texture); }, mc)
            .exceptionally(e -> { LOG.error("{} can't be read", file, e); return null; });
    }

    private static ResourceLocation file(ResourceLocation id, String name) {
        String path = FOLDER + "/" + id.getPath() + "/" + name;
        return ResourceLocation.fromNamespaceAndPath(id.getNamespace(), path);
    }

    private static Weapon read(ResourceLocation id) {
        try (Reader in = Minecraft.getInstance().getResourceManager().getResource(file(id, "weapon.json")).orElseThrow().openAsReader()) {
            return new Weapon(JsonParser.parseReader(in).getAsJsonObject(), file(id, "texture.png"));
        } catch (Exception e) {
            LOG.error("{} can't be drawn, its weapon.json is broken", id, e);
            return null;
        }
    }

    private static float[] floats(JsonArray a) {
        float[] out = new float[a.size()];
        for (int i = 0; i < out.length; i++) out[i] = a.get(i).getAsFloat();
        return out;
    }

    private static int[] ints(JsonArray a) {
        int[] out = new int[a.size()];
        for (int i = 0; i < out.length; i++) out[i] = a.get(i).getAsInt();
        return out;
    }

    /** the paint of a bone's faces: four corners, the direction, the place on the sheet */
    private static final class Faces {
        /** side: 0 may be left out in the inventory when it looks away, 1 always, 2 and 3 the two sides of a plane with two pictures; 4 is added for planes */
        final int count; final float[] corners, normals, uv; final int[] base, glow, side;

        Faces(float[] q, float texelU, float texelV) {
            count = q.length / 26; corners = new float[count * 12]; normals = new float[count * 3]; uv = new float[count * 8];
            base = new int[count]; glow = new int[count]; side = new int[count];
            for (int f = 0; f < count; f++) {
                int at = f * 26;
                System.arraycopy(q, at, corners, f * 12, 12); System.arraycopy(q, at + 12, normals, f * 3, 3);
                for (int axis = 0; axis < 2; axis++) { // a hair inside, so that no neighbour on the sheet shows at the rim
                    float lo = Float.MAX_VALUE, hi = -Float.MAX_VALUE;
                    for (int c = 0; c < 4; c++) { float v = q[at + 15 + c * 2 + axis]; lo = Math.min(lo, v); hi = Math.max(hi, v); }
                    for (int c = 0; c < 4; c++) { float v = q[at + 15 + c * 2 + axis]; uv[f * 8 + c * 2 + axis] = (v + (v == lo ? .02F : -.02F)) * (axis == 0 ? texelU : texelV); }
                }
                base[f] = (int) q[at + 23]; glow[f] = (int) q[at + 24]; side[f] = (int) q[at + 25];
            }
        }
    }

    private static final class Track {
        final int bone, channel; final float[] times, values; final boolean[] curved;

        Track(JsonObject o) {
            bone = o.get("bone").getAsInt(); channel = o.get("channel").getAsInt(); times = floats(o.getAsJsonArray("times")); values = floats(o.getAsJsonArray("values"));
            int[] c = ints(o.getAsJsonArray("curved")); curved = new boolean[c.length];
            for (int i = 0; i < c.length; i++) curved[i] = c[i] == 1;
        }

        float at(float t, int axis) {
            int lo = 0, hi = times.length; // the first key after t
            while (lo < hi) { int mid = (lo + hi) >>> 1; if (times[mid] > t) hi = mid; else lo = mid + 1; }
            if (lo == 0) return values[axis];
            if (lo == times.length) return values[(lo - 1) * 3 + axis];
            float a = values[(lo - 1) * 3 + axis], b = values[lo * 3 + axis], k = (t - times[lo - 1]) / (times[lo] - times[lo - 1]);
            if (times[lo] - times[lo - 1] < .002F) return a; // meant as a switch: nothing in between
            if (!curved[lo]) return a + (b - a) * k;
            float before = lo > 1 ? values[(lo - 2) * 3 + axis] : a, after = lo + 1 < times.length ? values[(lo + 1) * 3 + axis] : b;
            return .5F * (2 * a + (b - before) * k + (2 * before - 5 * a + 4 * b - after) * k * k + (3 * a - before - 3 * b + after) * k * k * k);
        }
    }

    private static final class Clip {
        /** head: seconds left out at the start when seen from outside, where the raised arm of the player is the wind-up already */
        final float length, head; final Track[] tracks;
        /** bones that go on with the idle clip meanwhile */
        final int[] keep;
        /** only in an inspect clip: places as the player's eye sees them, for the weapon or one of its bones, and for the two hands */
        final Path[] frames, right, left; final boolean[] own;
        /** only in the clips of a stance: runs in a ring; from which second the next click may take over; the second at which the blade is in the sheath; how far the chest is turned */
        final boolean loop; final float next, home; /** the player's body from outside, see Play.View.PARTS: every channel once or for every 1/60 s */ final float[][] figure; /** after a clip of its own: is the weapon drawn then (1), away (0), as before (-1) */ final int leaves;

        Clip(JsonObject o, int bones) {
            length = o.get("length").getAsFloat(); head = o.has("head") ? o.get("head").getAsFloat() : 0; List<Track> list = new ArrayList<>();
            o.getAsJsonArray("tracks").forEach(t -> list.add(new Track(t.getAsJsonObject()))); tracks = list.toArray(new Track[0]);
            keep = o.has("keep") ? ints(o.getAsJsonArray("keep")) : new int[0]; own = new boolean[bones];
            for (Track t : tracks) own[t.bone] = true;
            if (o.has("still")) for (int b : ints(o.getAsJsonArray("still"))) own[b] = true;
            loop = o.has("loop"); next = o.has("next") ? o.get("next").getAsFloat() : .18F; home = o.has("home") ? o.get("home").getAsFloat() : length; leaves = o.has("leaves") ? o.get("leaves").getAsInt() : -1;
            if (o.has("figure")) { JsonObject f = o.getAsJsonObject("figure"); figure = new float[Play.View.NAMES.length][]; for (int i = 0; i < figure.length; i++) figure[i] = floats(f.getAsJsonArray(Play.View.NAMES[i])); } else figure = null;
            frames = Path.all(o, "frames"); right = Path.all(o, "right"); left = Path.all(o, "left");
        }
    }

    /**
     * a way through the space before the eye, in 1/16 block: x to the right, y up, z towards the player. One place for every 1/rate second:
     * x y z, the turn as a quaternion, the size. "grip" is the point of the model that lies there
     */
    private static final class Path {
        final int bone, count; final float from, rate; final float[] grip, v, inside;

        Path(JsonObject o) {
            bone = o.has("bone") ? o.get("bone").getAsInt() : -1; from = o.get("from").getAsFloat(); rate = o.get("rate").getAsFloat();
            grip = o.has("grip") ? floats(o.getAsJsonArray("grip")) : new float[3]; v = floats(o.getAsJsonArray("poses")); count = v.length / 8;
            List<Float> in = new ArrayList<>();
            if (o.has("inside")) o.getAsJsonArray("inside").forEach(w -> { for (float x : floats(w.getAsJsonArray())) in.add(x); });
            inside = new float[in.size()]; for (int i = 0; i < inside.length; i++) inside[i] = in.get(i);
        }

        boolean isInside(float second) { for (int i = 0; i < inside.length; i += 2) if (second >= inside[i] - 1e-3F && second <= inside[i + 1] + 1e-3F) return true; return false; }

        void read(float second, float[] out, int to) {
            Vector3f at = new Vector3f(); Quaternionf turn = new Quaternionf(); out[to + 7] = at(second, at, turn);
            out[to] = at.x; out[to + 1] = at.y; out[to + 2] = at.z; out[to + 3] = turn.x; out[to + 4] = turn.y; out[to + 5] = turn.z; out[to + 6] = turn.w;
        }

        static Path[] all(JsonObject o, String name) {
            if (!o.has(name)) return new Path[0];
            List<Path> list = new ArrayList<>(); o.getAsJsonArray(name).forEach(p -> list.add(new Path(p.getAsJsonObject())));
            return list.toArray(new Path[0]);
        }

        /** the one that holds at this moment */
        static Path now(Path[] all, int bone, float second) {
            for (Path p : all) if (p.bone == bone && second >= p.from - 1e-4F && second < p.from + p.count / p.rate) return p;
            return null;
        }

        /** the place into at, the turn into turn; answers the size */
        float at(float second, Vector3f at, Quaternionf turn) {
            float k = Math.max(0, Math.min(count - 1, (second - from) * rate)); int i = Math.min((int) k, Math.max(0, count - 2)), a = i * 8, b = Math.min(i + 1, count - 1) * 8; k -= i;
            at.set(v[a] + (v[b] - v[a]) * k, v[a + 1] + (v[b + 1] - v[a + 1]) * k, v[a + 2] + (v[b + 2] - v[a + 2]) * k);
            turn.set(v[a + 3], v[a + 4], v[a + 5], v[a + 6]).slerp(new Quaternionf(v[b + 3], v[b + 4], v[b + 5], v[b + 6]), k).normalize();
            return v[a + 7] + (v[b + 7] - v[a + 7]) * k;
        }
    }

    private static final class Weapon {
        final int bones; final int[] parent; final float[] pivot, rest; final Faces[] faces; final int[][] sprites; final int[] timeline; final float texelU, texelV;
        final Clip idle, swing, swingLeft, inspect; /** bones only a clip brings out, and those of them that are gone at once when it is broken off */ final boolean[] hidden, snap; final Stance stance; final ItemTransforms transforms; final RenderType body, light; final boolean glows;

        Weapon(JsonObject o, ResourceLocation texture) {
            int[] size = ints(o.getAsJsonArray("texture")); texelU = 1F / size[0]; texelV = 1F / size[1]; timeline = ints(o.getAsJsonArray("timeline"));
            JsonArray list = o.getAsJsonArray("sprites"); sprites = new int[list.size()][];
            for (int i = 0; i < sprites.length; i++) sprites[i] = ints(list.get(i).getAsJsonArray());
            list = o.getAsJsonArray("bones"); bones = list.size(); parent = new int[bones]; pivot = new float[bones * 3]; rest = new float[bones * 9]; faces = new Faces[bones]; hidden = new boolean[bones]; snap = new boolean[bones]; boolean lit = false;
            for (int i = 0; i < bones; i++) {
                JsonObject b = list.get(i).getAsJsonObject(); parent[i] = b.get("parent").getAsInt();
                System.arraycopy(floats(b.getAsJsonArray("pivot")), 0, pivot, i * 3, 3); System.arraycopy(floats(b.getAsJsonArray("rotation")), 0, rest, i * 9, 3);
                rest[i * 9 + 6] = rest[i * 9 + 7] = rest[i * 9 + 8] = b.has("hidden") ? 0 : 1; hidden[i] = b.has("hidden"); snap[i] = b.has("snap");
                faces[i] = new Faces(floats(b.getAsJsonArray("quads")), texelU, texelV);
                for (int g : faces[i].glow) lit |= g >= 0;
            }
            glows = lit; JsonObject clips = o.getAsJsonObject("animations");
            idle = clips.has("idle") ? new Clip(clips.getAsJsonObject("idle"), bones) : null; swing = clips.has("swing") ? new Clip(clips.getAsJsonObject("swing"), bones) : null;
            swingLeft = clips.has("swing_left") ? new Clip(clips.getAsJsonObject("swing_left"), bones) : null;
            inspect = clips.has("inspect") ? new Clip(clips.getAsJsonObject("inspect"), bones) : null;
            stance = o.has("stance") ? new Stance(o.getAsJsonObject("stance"), bones) : null;
            JsonObject d = o.getAsJsonObject("display"); ItemTransform third = place(d, "thirdperson_righthand"), first = place(d, "firstperson_righthand");
            transforms = new ItemTransforms(third, third, first, first, place(d, "head"), place(d, "gui"), place(d, "ground"), place(d, "fixed"));
            body = o.get("translucent").getAsBoolean() ? RenderType.entityTranslucent(texture) : RenderType.entityCutoutNoCull(texture); light = Light.of(texture);
        }

        private static ItemTransform place(JsonObject display, String name) {
            if (!display.has(name)) return ItemTransform.NO_TRANSFORM;
            JsonObject o = display.getAsJsonObject(name); float[] r = floats(o.getAsJsonArray("rotation")), t = floats(o.getAsJsonArray("translation")), s = floats(o.getAsJsonArray("scale"));
            return new ItemTransform(new Vector3f(r[0], r[1], r[2]), new Vector3f(t[0] / 16, t[1] / 16, t[2] / 16), new Vector3f(s[0], s[1], s[2]));
        }

        /** out: turn, shift and size of every bone at this second of the clip */
        void pose(Clip clip, float second, float[] out) {
            System.arraycopy(rest, 0, out, 0, rest.length);
            if (clip != null) move(clip, second, out);
        }

        private void move(Clip clip, float second, float[] out) {
            for (Track t : clip.tracks) {
                int at = t.bone * 9 + t.channel * 3;
                for (int axis = 0; axis < 3; axis++) { float v = t.at(second, axis); if (t.channel == 0) out[at + axis] += v; else out[at + axis] = v; }
            }
        }

        /** a clip over the idle one, which goes on in the bones that only it moves */
        void poseOver(Clip clip, float second, float[] idling, float[] out) {
            for (int b = 0; b < bones; b++) System.arraycopy(clip.own[b] ? rest : idling, b * 9, out, b * 9, 9);
            move(clip, second, out);
        }
    }

    /** the clips of a weapon in a sheath, as the player sees them (eyes) and as they look from outside (body) */
    private static final class Stance {
        final int blade, sheath; final float wait; final String[] combo; final Map<String, Clip> eyes = new HashMap<>(), body = new HashMap<>(); final float[] hip;

        Stance(JsonObject o, int bones) {
            blade = o.get("blade").getAsInt(); sheath = o.get("sheath").getAsInt(); wait = o.get("wait").getAsFloat(); hip = o.has("hip") ? floats(o.getAsJsonArray("hip")) : null;
            List<String> list = new ArrayList<>(); o.getAsJsonArray("combo").forEach(c -> list.add(c.getAsString())); combo = list.toArray(new String[0]);
            for (var e : o.getAsJsonObject("eyes").entrySet()) eyes.put(e.getKey(), new Clip(e.getValue().getAsJsonObject(), bones));
            for (var e : o.getAsJsonObject("body").entrySet()) body.put(e.getKey(), new Clip(e.getValue().getAsJsonObject(), bones));
        }

        boolean has(String name) { return eyes.containsKey(name); }
        /** both hands are on the weapon */
        boolean both() { return eyes.get("hold_sheathed").left.length > 0; }

        Clip clip(boolean outside, String name) {
            Map<String, Clip> all = outside ? body : eyes; Clip c = all.get(name);
            if (c == null && !name.equals("hold_sheathed") && !name.equals("sheathe") && !name.equals("inspect")) c = all.get("hold_drawn");
            return c != null ? c : all.get("hold_sheathed");
        }
    }

    /** paint that is its own light: the plain colour of the texture, whatever the light around it */
    private static final class Light extends RenderType {
        private Light(String name, VertexFormat format, VertexFormat.Mode mode, int size, boolean crumbling, boolean sort, Runnable on, Runnable off) { super(name, format, mode, size, crumbling, sort, on, off); }

        private static final TriState BLUR = TriState.FALSE;

        static RenderType of(ResourceLocation texture) {
            return create("animated_weapon_light", DefaultVertexFormat.NEW_ENTITY, VertexFormat.Mode.QUADS, 1536, false, true, CompositeState.builder()
                .setShaderState(RENDERTYPE_EYES_SHADER).setTextureState(new TextureStateShard(texture, BLUR, false)).setTransparencyState(TRANSLUCENT_TRANSPARENCY)
                .setCullState(NO_CULL).setWriteMaskState(COLOR_WRITE).createCompositeState(false));
        }
    }

    // ---------------------------------------------------------------- swinging

    /** one hand of one creature */
    private static final class Hand {
        Weapon weapon; long start = -1, ended = -1000, changed, seen; float softness; boolean was; int tick; float[] from, last, idle;

        void change(long now, float time) {
            if (last == null || now - seen > 250) { changed = 0; return; }
            if (from == null || from.length != last.length) from = new float[last.length];
            System.arraycopy(last, 0, from, 0, last.length); changed = now; softness = time;
        }
    }

    private static final Map<LivingEntity, Hand[]> HANDS = new WeakHashMap<>();

    private static Clip swing(Weapon weapon, boolean left) { return left && weapon.swingLeft != null ? weapon.swingLeft : weapon.swing; }

    /** the state of this hand, with a new swing noticed and a finished one ended */
    private static Hand hand(Weapon weapon, LivingEntity entity, boolean left, long now) {
        Hand[] both = HANDS.computeIfAbsent(entity, e -> new Hand[] {new Hand(), new Hand()});
        Hand hand = both[left ? 1 : 0]; Clip swing = swing(weapon, left);
        if (hand.weapon != weapon) { both[left ? 1 : 0] = hand = new Hand(); hand.weapon = weapon; }
        boolean main = entity.getMainArm() == HumanoidArm.LEFT == left, swinging = entity.swinging && entity.swingingArm == (main ? InteractionHand.MAIN_HAND : InteractionHand.OFF_HAND);
        boolean hit = swinging && (!hand.was || entity.swingTime < hand.tick);
        hand.was = swinging; hand.tick = entity.swingTime;
        // while mining the arm swings without a break: a running swing gets half its time before the next one takes over
        if (hit && swing != null && (hand.start < 0 || now - hand.start > swing.length * 500)) { hand.change(now, hand.start < 0 ? INTO_SWING : NEXT_SWING); hand.start = now; if (main && entity == Minecraft.getInstance().player) Inspect.stop(); }
        if (hand.start >= 0 && now - hand.start >= swing.length * 1000) { hand.change(now, OUT_OF_SWING); hand.start = -1; hand.ended = now; }
        return hand;
    }

    private static void pose(Weapon weapon, LivingEntity entity, boolean left, boolean outside, long now, float[] out) {
        Hand hand = hand(weapon, entity, left, now); Clip swing = swing(weapon, left);
        if (hand.start >= 0) {
            if (swing.keep.length > 0) { idle(weapon, now, out); if (hand.idle == null) hand.idle = new float[weapon.rest.length]; System.arraycopy(out, 0, hand.idle, 0, weapon.rest.length); }
            weapon.pose(swing, (now - hand.start) / 1000F + (outside ? swing.head : 0), out);
            for (int b : swing.keep) System.arraycopy(hand.idle, b * 9, out, b * 9, 9);
        } else idle(weapon, now, out);
        float k = (now - hand.changed) / hand.softness;
        if (hand.changed != 0 && k < 1) {
            k = k * k * (3 - 2 * k);
            for (int i = 0; i < weapon.rest.length; i++) {
                float step = out[i] - hand.from[i];
                if (i % 9 < 3) step -= 360 * Math.round(step / 360); // the short way round
                out[i] = hand.from[i] + step * k;
            }
        }
        if (hand.last == null) hand.last = new float[weapon.rest.length];
        System.arraycopy(out, 0, hand.last, 0, weapon.rest.length); hand.seen = now;
    }

    private static void idle(Weapon weapon, long now, float[] out) {
        weapon.pose(weapon.idle, weapon.idle == null ? 0 : (now % (long) (weapon.idle.length * 1000)) / 1000F, out);
    }

    // ---------------------------------------------------------------- a weapon with a hold and attacks of its own

    /**
     * For attacks of your own: starts a clip of the weapon in this player's main hand, for example AnimatedWeapons.play(player, "combo_2"). Answers whether there is such a clip.
     * Only on the client, for every player that is to be seen with it. From the server send a packet of your own to all who see the player (PacketDistributor, "tracking entity and self") and call this when it arrives.
     */
    public static boolean play(net.minecraft.world.entity.player.Player player, String clip) {
        Item item = player.getMainHandItem().getItem(); Weapon weapon = ITEMS.containsKey(item) ? weapon(item) : null;
        if (weapon == null || weapon.stance == null || !weapon.stance.has(clip)) return false;
        long now = Util.getMillis(); Play.of(player, weapon, now).go(clip, 70, now); return true;
    }


    /** what one player does with it. Every player's own screen works it out for all players it sees, from the swings the game tells it about */
    private static final class Play {
        Weapon weapon; String name = "hold_sheathed"; long start, seen, taken, changed, posed; float softness = 1, walks, sneaks, airs; boolean out, was, queued; int tick, step; final View eyes = new View(false), body = new View(true);

        static final Map<LivingEntity, Play> ALL = new WeakHashMap<>(); /** the player's last right click: a door is not opened with a cut */ static long used;

        static Play of(LivingEntity entity, Weapon weapon, long now) {
            Play p = ALL.computeIfAbsent(entity, e -> new Play());
            if (p.weapon != weapon || now - p.seen > 600) p.take(weapon, now);
            p.seen = now; p.update(entity, now);
            return p;
        }

        /** just taken in the hand */
        void take(Weapon w, long now) { weapon = w; name = "hold_sheathed"; start = taken = now; out = queued = was = false; step = 0; changed = 0; eyes.known = body.known = false; eyes.past = body.past = null; }

        private Clip clip() { return weapon.stance.clip(false, name); }
        private boolean cutting() { return !clip().loop && !name.equals("sheathe") && !name.equals("inspect"); }

        void go(String to, float soft, long now) { eyes.keep(); body.keep(); name = to; start = changed = now; softness = soft; queued = false; }

        private void cut(long now) {
            Stance s = weapon.stance;
            if (name.equals("sheathe") && (now - start) / 1000F >= clip().home) out = false;
            if (!out || s.combo.length == 0) { boolean draw = s.has("iai"); if (!draw && s.combo.length == 0) return; out = true; step = draw ? 0 : 1; go(draw ? "iai" : s.combo[0], 70, now); }
            else go(s.combo[step++ % s.combo.length], 70, now);
        }

        /** a clip has run out, or the wait is over */
        private void rest(boolean drawn, long now) { out = drawn && weapon.stance.has("hold_drawn"); go(out ? "hold_drawn" : "hold_sheathed", drawn == out ? 220 : 380, now); }

        private void update(LivingEntity entity, long now) {
            boolean swinging = entity.swinging && entity.swingingArm == InteractionHand.MAIN_HAND, hit = swinging && (!was || entity.swingTime < tick); was = swinging; tick = entity.swingTime; Minecraft mc = Minecraft.getInstance(); if (entity == mc.player && now - used < 80) hit = false;
            float age = (now - start) / 1000F; Clip c = clip();
            // a click is seen at once; only a cut that has hardly begun is finished first, and while a block is being dug the cuts follow each other more calmly
            float free = !cutting() ? 0 : entity == mc.player && mc.gameMode != null && mc.gameMode.isDestroying() ? c.length * .75F : Math.min(c.next, c.length);
            if (hit) { if (age >= free) cut(now); else queued = true; }
            else if (queued && age >= free) cut(now);
            else if (c.loop) { if (out && age >= weapon.stance.wait) { if (weapon.stance.has("sheathe")) go("sheathe", 220, now); else rest(false, now); } }
            else if (age >= c.length) rest(!name.equals("sheathe") && !name.equals("inspect") && (c.leaves < 0 ? out : c.leaves == 1), now);
        }

        /** the last picture and the way into the next clip, seen by the player or from outside */
        final class View {
            /** where things stand in the row of numbers: blade, sheath, right and left fist (place 3, turn 4, size 1), then the figure */
            static final int BLADE = 0, SHEATH = 8, RIGHT = 16, LEFT = 24, HIPS = 32, CHEST = 39, HEAD = 43, RIGHT_FOOT = 47, LEFT_FOOT = 51, RIGHT_ELBOW = 55, LEFT_ELBOW = 58, ALL = 61;
            static final String[] NAMES = {"hips", "chest", "head", "right_foot", "left_foot", "right_elbow", "left_elbow"};
            /** first number, how many plain numbers, whether a turn follows them */
            private static final int[][] PARTS = {{SHEATH, 3, 1}, {BLADE, 3, 1}, {RIGHT, 3, 1}, {LEFT, 3, 1}, {HIPS, 3, 1}, {CHEST, 0, 1}, {HEAD, 0, 1}, {RIGHT_FOOT, 4, 0}, {LEFT_FOOT, 4, 0}, {RIGHT_ELBOW, 3, 0}, {LEFT_ELBOW, 3, 0}};
            private static final int[][] FIGURE = {{HIPS, 7}, {CHEST, 4}, {HEAD, 4}, {RIGHT_FOOT, 4}, {LEFT_FOOT, 4}, {RIGHT_ELBOW, 3}, {LEFT_ELBOW, 3}};
            final boolean outside; boolean known, soft, fresh, inside; float[] pose, old, idling, remains; Clip clip; float second; /** the cut before this one: what it has left in the air fades by itself */ Clip past; float pastSecond, pastAt;
            float[] v = new float[ALL], before = new float[ALL]; private final float[] a = new float[ALL], b = new float[ALL], c = new float[ALL], gap = new float[PARTS.length * 6], speed = new float[PARTS.length * 6]; private final int[] on = new int[4]; private long shown; private float step; final float[][] grips = new float[2][];
            View(boolean outside) { this.outside = outside; }

            void keep() {
                soft = fresh = known; past = known && !clip.loop && !name.equals("inspect") ? clip : null; pastAt = second;
                if (known) { if (old == null || old.length != pose.length) old = new float[pose.length]; System.arraycopy(pose, 0, old, 0, pose.length); }
            }

            private void read(Clip clip, float second, float[] out) {
                java.util.Arrays.fill(out, 0); Path blade = Path.now(clip.frames, weapon.stance.blade, second), sheath = weapon.stance.sheath < -1 ? null : Path.now(clip.frames, weapon.stance.sheath, second), right = Path.now(clip.right, -1, second), left = Path.now(clip.left, -1, second);
                if (blade != null) { blade.read(second, out, BLADE); inside = blade.isInside(second); grips[0] = blade.grip; } if (sheath != null) { sheath.read(second, out, SHEATH); grips[1] = sheath.grip; } if (right != null) right.read(second, out, RIGHT); if (left != null) left.read(second, out, LEFT);
                if (clip.figure == null) { out[HIPS + 6] = out[CHEST + 3] = out[HEAD + 3] = 1; return; }
                for (int p = 0; p < FIGURE.length; p++) {
                    int at = FIGURE[p][0], n = FIGURE[p][1]; float[] f = clip.figure[p]; float k = Math.min(second * 60, f.length / n - 1); int i = (int) k, j = Math.min(i + 1, f.length / n - 1); k -= i;
                    for (int q = 0; q < n; q++) out[at + q] = f[i * n + q] + (f[j * n + q] - f[i * n + q]) * k;
                }
            }

            /** what lies in the sheath and the fists that hold something are taken against that thing, so that they stay on it */
            private void split(float[] v, float[] out) {
                System.arraycopy(v, 0, out, 0, ALL);
                for (int k = 0; k < 4; k++) if (on[k] >= 0 && v[k * 8 + 7] > 0) {
                    int s = k * 8, o = on[k]; Quaternionf q = turn(v, o + 3).conjugate(); Vector3f d = q.transform(new Vector3f(v[s] - v[o], v[s + 1] - v[o + 1], v[s + 2] - v[o + 2])).div(v[o + 7]); put(out, s, d); put(out, s + 3, q.mul(turn(v, s + 3)));
                }
            }

            private void join(float[] v) {
                for (int k : new int[] {0, 2, 3}) if (on[k] >= 0 && v[k * 8 + 7] > 0) {
                    int s = k * 8, o = on[k]; Quaternionf q = turn(v, o + 3); Vector3f d = q.transform(new Vector3f(v[s], v[s + 1], v[s + 2]).mul(v[o + 7])).add(v[o], v[o + 1], v[o + 2]); put(v, s, d); put(v, s + 3, q.mul(turn(v, s + 3)));
                }
            }

            private boolean near(int s, int o) { return v[s + 7] > 0 && v[o + 7] > 0 && Mth.square(v[s] - v[o]) + Mth.square(v[s + 1] - v[o + 1]) + Mth.square(v[s + 2] - v[o + 2]) < 3.2F * 3.2F; }

            /** out += the way from x to y, times by: shift and turn of every part, 6 numbers each */
            private void way(float[] x, float[] y, float by, float[] out) {
                for (int p = 0; p < PARTS.length; p++) {
                    int s = PARTS[p][0], n = PARTS[p][1], t = p * 6; if (s < 32 && (x[s + 7] <= 0 || y[s + 7] <= 0)) continue;
                    for (int i = 0; i < n; i++) out[t + i] += (y[s + i] - x[s + i]) * by;
                    if (PARTS[p][2] == 0) continue;
                    Quaternionf q = turn(y, s + n).mul(turn(x, s + n).conjugate()); if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w); float l = (float) Math.sqrt(q.x * q.x + q.y * q.y + q.z * q.z), f = (l > 1e-6F ? 2 * (float) Math.atan2(l, q.w) / l : 2) * by;
                    out[t + 3] += q.x * f; out[t + 4] += q.y * f; out[t + 5] += q.z * f;
                }
            }

            void show(long now) {
                int n = weapon.rest.length; if (pose == null || pose.length != n) { pose = new float[n]; idling = new float[n]; remains = new float[n]; soft = false; }
                clip = weapon.stance.clip(outside, name); second = (now - start) / 1000F; second = clip.loop ? second % clip.length : Math.min(second, clip.length);
                idle(weapon, now, idling); weapon.poseOver(clip, second, idling, pose); float[] last = before; before = v; v = last; float dt = (now - shown) / 1000F; float k = (now - changed) / softness;
                if (soft && fresh) {
                    // the first picture of a new clip: how far it is from what was seen, and how fast that was going
                    read(clip, 1 / 60F, c); read(clip, 0, b); read(clip, second, v); hang(); java.util.Arrays.fill(gap, 0); java.util.Arrays.fill(speed, 0);
                    float[] x = new float[ALL], y = new float[ALL]; split(before, x); split(b, y); way(y, x, 1, gap); split(c, a); way(y, a, -60, speed); if (step > .001F && step < .1F) { split(previous, a); way(a, x, 1 / step, speed); way(a, x, Math.min(dt, .1F) / step, gap); }
                    fresh = false;
                } else { read(clip, second, v); hang(); }
                if (soft && k < 1) {
                    float x = (1 - k) * (1 - k) * (1 + 2 * k), y = softness / 1000 * k * (1 - k) * (1 - k); split(v, a);
                    for (int p = 0; p < PARTS.length; p++) {
                        int s = PARTS[p][0], m = PARTS[p][1], t = p * 6; if (s < 32 && a[s + 7] <= 0) continue;
                        for (int i = 0; i < m; i++) a[s + i] += gap[t + i] * x + speed[t + i] * y;
                        if (PARTS[p][2] == 0) continue;
                        Vector3f w = new Vector3f(gap[t + 3] * x + speed[t + 3] * y, gap[t + 4] * x + speed[t + 4] * y, gap[t + 5] * x + speed[t + 5] * y); float l = w.length(); if (l > 1e-5F) put(a, s + m, new Quaternionf().rotationAxis(l, w.x / l, w.y / l, w.z / l).mul(turn(a, s + m)));
                    }
                    join(a); System.arraycopy(a, 0, v, 0, ALL); k = k * k * (3 - 2 * k);
                    for (int i = 0; i < n; i++) {
                        if (weapon.hidden[i / 9] || i % 9 > 5 && old[i] < .01F && pose[i] > .01F) continue; // what only a clip shows is gone at once, what it had put away is back at once
                        float d = pose[i] - old[i]; if (i % 9 < 3) d -= 360 * Math.round(d / 360);
                        pose[i] = old[i] + d * k;
                    }
                }
                if (dt > 0 || !known) { System.arraycopy(before, 0, previous, 0, ALL); step = known ? dt : 0; } else System.arraycopy(v, 0, before, 0, ALL);
                shown = now;
                if (past != null) {
                    pastSecond = pastAt + (now - start) / 1000F; if (past == clip || pastSecond >= past.length) past = null;
                    else {
                        weapon.poseOver(past, pastSecond, idling, remains);
                        for (int i = 0; i < weapon.bones; i++) if (weapon.hidden[i] && past.own[i] && !clip.own[i]) System.arraycopy(remains, i * 9, pose, i * 9, 9);
                    }
                }
                known = true;
            }
            private final float[] previous = new float[ALL];

            private void hang() { on[0] = inside ? SHEATH : -1; on[1] = -1; on[2] = near(RIGHT, BLADE) ? BLADE : -1; on[3] = near(LEFT, SHEATH) ? SHEATH : near(LEFT, BLADE) ? BLADE : -1; }
        }

        static Quaternionf turn(float[] v, int s) { return new Quaternionf(v[s], v[s + 1], v[s + 2], v[s + 3]).normalize(); }
        static void put(float[] v, int s, Vector3f p) { v[s] = p.x; v[s + 1] = p.y; v[s + 2] = p.z; }
        static void put(float[] v, int s, Quaternionf q) { v[s] = q.x; v[s + 1] = q.y; v[s + 2] = q.z; v[s + 3] = q.w; }

        /** moves the thing at s along with a change of the thing it lies in */
        static void follow(float[] v, int s, float[] before, float[] after, int in) {
            Quaternionf a = new Quaternionf(before[in + 3], before[in + 4], before[in + 5], before[in + 6]), b = new Quaternionf(after[in + 3], after[in + 4], after[in + 5], after[in + 6]), d = new Quaternionf(b).mul(a.conjugate(new Quaternionf()));
            Vector3f p = d.transform(new Vector3f(v[s] - before[in], v[s + 1] - before[in + 1], v[s + 2] - before[in + 2])); Quaternionf q = d.mul(new Quaternionf(v[s + 3], v[s + 4], v[s + 5], v[s + 6]));
            v[s] = p.x + after[in]; v[s + 1] = p.y + after[in + 1]; v[s + 2] = p.z + after[in + 2]; v[s + 3] = q.x; v[s + 4] = q.y; v[s + 5] = q.z; v[s + 6] = q.w;
        }
    }

    /**
     * the player's whole body from outside. Its space: 1/16 block, x to the player's right, y up, z back, 0 between the shoulders of the standing player, ground at y=-22.
     * The game has posed the player and is about to draw: here pelvis, chest, head, arms and legs take their places
     */
    private static final class Outside {
        private static boolean running; private static AbstractClientPlayer who; private static Matrix4f body; private static Matrix3f bodyNormal; private static Play play; private static MultiBufferSource raw; private static final float[] room = new float[32], hip = new float[8]; private static final List<Bend> bends = new ArrayList<>(); private static Matrix4f cape;
        private static final Vector3f WAIST = new Vector3f(0, -5, 0), PELVIS = new Vector3f(0, -10, 0);

        static void draw(RenderPlayerEvent.Pre event) {
            PlayerRenderState state = event.getRenderState(); if (running || Minecraft.getInstance().level == null || !(Minecraft.getInstance().level.getEntity(state.id) instanceof AbstractClientPlayer player)) return;
            ItemStack stack = player.getMainHandItem(); Weapon weapon = running || !ITEMS.containsKey(stack.getItem()) ? null : weapon(stack.getItem());
            if (weapon == null || weapon.stance == null || weapon.stance.body.isEmpty() || player.isInvisible() || player.isSleeping() || player.isFallFlying() || player.isAutoSpinAttack() || player.hasPose(Pose.SWIMMING)) return;
            event.setCanceled(true); running = true; who = player; body = null; cape = null; bends.clear(); long now = Util.getMillis(); play = Play.of(player, weapon, now); play.body.show(now);
            PoseStack pose = event.getPoseStack(); raw = event.getMultiBufferSource(); PlayerModel model = event.getRenderer().getModel(); float part = event.getPartialTick();
            boolean crouching = state.isCrouching; float swing = state.attackTime;
            try {
                event.getRenderer().render(state, pose, type -> {
                    if (body == null) { try { pose(model, player, pose.last(), part, now, state.isPassenger, crouching); } catch (RuntimeException e) { bends.clear(); LOG.error("AnimatedWeapons: the body could not be posed", e); } state.isCrouching = false; state.attackTime = 0; } // cape and wings hang on the posed chest, they must not bend once more
                    VertexConsumer out = raw.getBuffer(type);
                    if (cape != null && back(player, type)) return new Shifted(out, cape);
                    return bends.isEmpty() || type.mode() != VertexFormat.Mode.QUADS ? out : new Bent(out, bends);
                }, event.getPackedLight());
            } finally { state.isCrouching = crouching; state.attackTime = swing; running = false; body = null; raw = null; }
        }

        /** what is worn on the back and drawn without asking the chest where it is */
        private static boolean back(AbstractClientPlayer player, RenderType type) {
            ResourceLocation cloak = player.getSkin().capeTexture(), wings = player.getSkin().elytraTexture();
            return cloak != null && (type == RenderType.entitySolid(cloak) || type == RenderType.armorCutoutNoCull(cloak)) || wings != null && type == RenderType.armorCutoutNoCull(wings) || type == RenderType.armorCutoutNoCull(ELYTRA);
        }
        private static final ResourceLocation ELYTRA = ResourceLocation.withDefaultNamespace("textures/entity/equipment/wings/elytra.png");

        /** the pelvis carries the hips and the chest, the chest the shoulders, the head and all that is in the hands */
        private static final class Trunk {
            final Vector3f shift; final Matrix3f hips, chest; final Vector3f waist;
            Trunk(Vector3f shift, Matrix3f hips, Matrix3f chest) { this.shift = shift; this.hips = hips; this.chest = chest; waist = low(new Vector3f(WAIST)); }
            Vector3f low(Vector3f p) { return hips.transform(p.sub(PELVIS)).add(PELVIS).add(shift); }
            Vector3f up(Vector3f p) { return chest.transform(p.sub(WAIST)).add(waist); }
        }

        private static final class Limb { Vector3f root, joint, end; Matrix3f upper, lower; }

        /** two bones of the length a: from the root to the goal, the joint towards pole. The root gives way by up to pull when it is too far. back: where the z of the lower half looks */
        private static Limb limb(Vector3f root, Vector3f goal, Vector3f pole, float a, float pull, Vector3f back) {
            Limb l = new Limb(); Vector3f d = new Vector3f(goal).sub(root); float n = d.length(), most = 2 * a - .02F; l.root = new Vector3f(root);
            if (n > most) { l.root.add(new Vector3f(d).mul(Math.min(pull, n - most) / n)); d.set(goal).sub(l.root); n = d.length(); }
            Vector3f u = n > 1e-6F ? d.div(n) : new Vector3f(0, -1, 0); float m = Math.min(Math.max(n, 1.2F), most), h = (float) Math.sqrt(Math.max(0, a * a - m * m / 4)); Vector3f side = new Vector3f(pole).sub(new Vector3f(u).mul(pole.dot(u)));
            if (side.length() < 1e-4F) side = new Vector3f(u).cross(1, 0, 0); side.normalize();
            l.joint = new Vector3f(l.root).add(new Vector3f(u).mul(m / 2)).add(side.mul(h)); l.end = new Vector3f(l.root).add(new Vector3f(u).mul(m));
            Vector3f y = new Vector3f(l.end).sub(l.joint).normalize(), z = new Vector3f(back).sub(new Vector3f(y).mul(back.dot(y))); if (z.length() < 1e-4F) z = new Vector3f(y).cross(1, 0, 0); z.normalize();
            l.lower = new Matrix3f(new Vector3f(y).cross(z), y, z); l.upper = new Matrix3f().set(new Quaternionf().rotationTo(y, new Vector3f(l.joint).sub(l.root).normalize())).mul(l.lower); return l;
        }

        private static Matrix3f lean(float twist, float bend) { return new Matrix3f().rotateY((float) Math.toRadians(-twist)).rotateX((float) Math.toRadians(-bend)); }

        /** puts a part of the model where a place and a turn in the body's space say */
        private static void put(ModelPart part, Vector3f at, Matrix3f turn, boolean mirror) {
            Matrix3f m = new Matrix3f(turn); float x = at.x; if (mirror) { x = -x; m = new Matrix3f().scale(-1, 1, 1).mul(m).scale(-1, 1, 1); }
            m = new Matrix3f().rotateZ((float) Math.PI).mul(m); part.x = -x; part.y = 2 - at.y; part.z = at.z;
            part.xRot = (float) Math.atan2(m.m12, m.m22); part.yRot = (float) Math.asin(Math.max(-1, Math.min(1, -m.m02))); part.zRot = (float) Math.atan2(m.m01, m.m00);
        }

        private static Matrix3f turn(ModelPart part) { return new Matrix3f().rotationZYX(part.zRot, part.yRot, part.xRot); }

        /** the quads of this part are bent at y=at: rel turns the lower half against the upper one */
        private static void bend(PoseStack.Pose view, ModelPart part, Matrix3f rel, boolean mirror, float at, float middle, float half, float from, float to) {
            if (mirror) rel = new Matrix3f().scale(-1, 1, 1).mul(rel).scale(-1, 1, 1);
            Matrix4f m = new Matrix4f(view.pose()).translate(part.x / 16, part.y / 16, part.z / 16).rotateZYX(part.zRot, part.yRot, part.xRot).scale(1 / 16F); bends.add(new Bend(m, rel, at, middle, half, from, to));
        }

        /** the second layer of the skin goes with the limb under it */
        private static void over(ModelPart sleeve, ModelPart limb) {} // it hangs on the limb already

        private static void pose(PlayerModel model, AbstractClientPlayer player, PoseStack.Pose at, float part, long now, boolean riding, boolean crouching) {
            body = new Matrix4f(at.pose()); bodyNormal = new Matrix3f(at.normal()); boolean mirror = player.getMainArm() == HumanoidArm.LEFT, both = play.weapon.stance.both(), spare = both && player.getOffhandItem().isEmpty(); Play.View view = play.body; float[] v = view.v;
            Matrix4f space = body; space.translate(0, 2 / 16F, 0).rotateZ((float) Math.PI); bodyNormal.rotateZ((float) Math.PI); if (mirror) { space.scale(-1, 1, 1); bodyNormal.scale(-1, 1, 1); }
            // standing still the legs do what the clip says, on the way they walk
            float speed = Math.min(1, player.walkAnimation.speed(part)), dt = Math.min(200, now - play.posed) / 1000F, soft = 1 - (float) Math.exp(-dt / .07F); boolean air = !player.onGround() && !riding && !player.getAbilities().flying; play.posed = now;
            play.walks += ((riding || air || player.isInWater() ? 1 : Mth.clamp((speed - .04F) * 2.4F, 0, 1)) - play.walks) * soft; play.sneaks += ((crouching ? 1 : 0) - play.sneaks) * soft; play.airs += ((air ? 1 : 0) - play.airs) * soft; float w = play.walks, s = play.sneaks;
            Matrix3f hips = new Matrix3f().set(Play.turn(v, Play.View.HIPS + 3)), chest = new Matrix3f(hips).mul(new Matrix3f().set(Play.turn(v, Play.View.CHEST)));
            if (w > 0) hips = new Matrix3f().set(new Quaternionf().slerp(Play.turn(v, Play.View.HIPS + 3), 1 - .75F * w));
            if (s > 0) { hips.mul(lean(0, 8 * s)); chest.mul(lean(0, 24 * s)); }
            Trunk t = new Trunk(new Vector3f(v[Play.View.HIPS], v[Play.View.HIPS + 1], v[Play.View.HIPS + 2]).mul(1 - w).add(0, -1.5F * s, 2 * s), hips, chest); Matrix3f down = new Matrix3f().scale(-1, -1, 1);
            // head: looks where the game says, sits on the chest
            Matrix3f look = turn(model.head), more = new Matrix3f().set(Play.turn(v, Play.View.HEAD)); put(model.head, t.up(new Vector3f(0, 2, 0)), new Matrix3f(), mirror); if (mirror) more = new Matrix3f().scale(-1, 1, 1).mul(more).scale(-1, 1, 1);
            look.mul(new Matrix3f(down).mul(more).mul(down)); model.head.xRot = (float) Math.atan2(look.m12, look.m22); model.head.yRot = (float) Math.asin(Math.max(-1, Math.min(1, -look.m02))); model.head.zRot = (float) Math.atan2(look.m01, look.m00); over(model.hat, model.head);
            put(model.body, t.up(new Vector3f(0, 2, 0)), new Matrix3f(chest).mul(down), mirror); over(model.jacket, model.body); bend(at, model.body, new Matrix3f(down).mul(new Matrix3f(chest).transpose()).mul(hips).mul(down), mirror, 7, 0, 4, 0, 12);
            for (int side = 1; side >= -1; side -= 2) {
                boolean right = side == 1 != mirror; int foot = side == 1 ? Play.View.RIGHT_FOOT : Play.View.LEFT_FOOT; ModelPart leg = right ? model.rightLeg : model.leftLeg;
                Matrix3f game = turn(leg); if (mirror) game = new Matrix3f().scale(-1, 1, 1).mul(game).scale(-1, 1, 1); game = new Matrix3f(down).mul(game); // the leg as the game swings it, with a knee that bends on the way forwards
                float phase = player.walkAnimation.position(part) * .6662F + (right ? 0 : (float) Math.PI), flex = riding ? .5F : speed * (.12F + .85F * Math.max(0, (float) Math.sin(phase))) + .35F * play.airs; Vector3f hip = t.low(new Vector3f(1.9F * side, -10, 0));
                Vector3f knee = game.transform(new Vector3f(0, 6, 0)).add(hip), sole = new Matrix3f(game).rotateX(flex).transform(new Vector3f(0, 6, 0)).add(knee);
                Matrix3f toe = lean(side * v[foot + 3], 0); Vector3f goal = new Vector3f(1.9F * side + v[foot], -22 + v[foot + 1] + 2.13F * s, v[foot + 2]).lerp(sole, w), pole = toe.transform(new Vector3f(0, .15F, -1)).lerp(game.transform(new Vector3f(0, 0, -1)), w), back = toe.transform(new Vector3f(0, 0, 1)).lerp(game.transform(new Vector3f(0, 0, 1)), w);
                Limb l = limb(hip, goal, pole, 6, 0, back); put(leg, l.root, l.upper, mirror); over((right ? model.rightPants : model.leftPants), leg); bend(at, leg, new Matrix3f(l.upper).transpose().mul(l.lower), mirror, 6, 0, 2, 0, 12);
            }
            // arms and what they hold
            for (int k = 0; k < 32; k += 8) { Play.put(room, k, t.up(new Vector3f(v[k], v[k + 1], v[k + 2]))); Play.put(room, k + 3, new Quaternionf().setFromNormalized(chest).mul(Play.turn(v, k + 3))); room[k + 7] = v[k + 7]; }
            for (int side = 1; side >= -1; side -= 2) {
                boolean right = side == 1 != mirror; int k = side == 1 ? Play.View.RIGHT : Play.View.LEFT, e = side == 1 ? Play.View.RIGHT_ELBOW : Play.View.LEFT_ELBOW; ModelPart arm = right ? model.rightArm : model.leftArm; Vector3f shoulder = t.up(new Vector3f(5 * side, 0, 0));
                if (v[k + 7] <= 0 || side == -1 && !spare) { shoulder.x = mirror ? -shoulder.x : shoulder.x; arm.x = -shoulder.x; arm.y = 2 - shoulder.y; arm.z = shoulder.z; }
                else {
                    Limb l = limb(shoulder, new Vector3f(room[k], room[k + 1], room[k + 2]), chest.transform(new Vector3f(v[e], v[e + 1], v[e + 2])), 4, 2, Play.turn(room, k + 3).transform(new Vector3f(0, 0, 1))); put(arm, l.root, l.upper, mirror);
                    bend(at, arm, new Matrix3f(l.upper).transpose().mul(l.lower), mirror, 4, right ? -1 : 1, 2, -2, 10);
                }
                over((right ? model.rightSleeve : model.leftSleeve), arm);
            }
            float[] h = play.weapon.stance.hip;
            if (h != null) { Play.put(hip, 0, t.low(new Vector3f(h[0], h[1], h[2]))); Play.put(hip, 3, new Quaternionf().setFromNormalized(hips).mul(Play.turn(h, 3))); hip[7] = h[7]; }
            Matrix4f moved = new Matrix4f().translation(t.waist).mul(new Matrix4f().set(chest)).translate(-WAIST.x, -WAIST.y, -WAIST.z), px = new Matrix4f(space).scale(1 / 16F); cape = new Matrix4f(px).mul(moved).mul(new Matrix4f(px).invert());
        }
    }

    /** one limb on its way to the screen: its faces are cut at the joint and bent there with a mitre, whatever is painted on them: skin, sleeve, armour */
    private static final class Bend {
        final Matrix4f to, from; final Matrix3f rel, turn; final float at, middle, half, top, end; final Vector3f mitre;

        Bend(Matrix4f to, Matrix3f rel, float at, float middle, float half, float top, float end) {
            this.to = to; from = new Matrix4f(to).invert(); this.rel = rel; this.at = at; this.middle = middle; this.half = half; this.top = top; this.end = end; mitre = rel.transform(new Vector3f(0, 1, 0)).add(0, 1, 0).normalize();
            Matrix3f m = new Matrix3f(to).scale(16); turn = new Matrix3f(m).mul(rel).mul(new Matrix3f(m).invert());
        }

        /** are these four corners those of a box around this limb, blown up a little or not? */
        boolean mine(Vector3f[] q) {
            for (Vector3f p : q) {
                float z = Math.abs(p.z) - 2, x = Math.abs(p.x - middle) - half, y = p.y < (top + end) / 2 ? top - p.y : p.y - end;
                if (z < -.03F || z > 1.7F || Math.abs(y - z) > .04F) return false;
                // an arm of a thin skin is half as much narrower on each side; its middle lies half a unit further in
                if (Math.abs(x - z) > .04F && Math.abs(Math.abs(p.x - middle * .5F) - half + .5F - z) > .04F) return false;
            }
            return true;
        }

        void below(Vector3f p) { p.y -= at; rel.transform(p); p.y += at; }

        /** the point of this edge that lies on the mitre */
        Vector3f seam(Vector3f p) {
            float a = Math.abs(mitre.y) > .2F ? -(p.x * mitre.x + p.z * mitre.z) / mitre.y : 0; a = Math.max(-3.4F, Math.min(3.4F, a)); Vector3f high = new Vector3f(p.x, a, p.z), low = rel.transform(new Vector3f(p.x, -a, p.z)), m = new Vector3f(high).add(low).mul(.5F); float l = m.length();
            return m.mul(l > 1e-5F ? Math.min(1.4F, high.length() / l) : 1).add(0, at, 0);
        }
    }

    /** hands every quad on, those of a limb in two bent halves */
    private static final class Bent implements VertexConsumer {
        private final VertexConsumer out; private final List<Bend> bends; private int n; private final Vector3f[] p = new Vector3f[4], q = {new Vector3f(), new Vector3f(), new Vector3f(), new Vector3f()}; private final float[] u = new float[4], v = new float[4]; private float nx, ny, nz; private int overlay, light;
        private int color;
        Bent(VertexConsumer out, List<Bend> bends) { this.out = out; this.bends = bends; }

        @Override public void addVertex(float x, float y, float z, int color, float u, float v, int overlay, int light, float nx, float ny, float nz) { this.color = color; take(x, y, z, u, v, overlay, light, nx, ny, nz); }
        private void emit(Vector3f p, float u, float v, Vector3f n) { out.addVertex(p.x, p.y, p.z, color, u, v, overlay, light, n.x, n.y, n.z); }
        @Override public VertexConsumer addVertex(float x, float y, float z) { return out.addVertex(x, y, z); }
        @Override public VertexConsumer setColor(int r, int g, int b, int a) { return out.setColor(r, g, b, a); }
        @Override public VertexConsumer setUv(float u, float v) { return out.setUv(u, v); }
        @Override public VertexConsumer setUv1(int u, int v) { return out.setUv1(u, v); }
        @Override public VertexConsumer setUv2(int u, int v) { return out.setUv2(u, v); }
        @Override public VertexConsumer setNormal(float x, float y, float z) { return out.setNormal(x, y, z); }

        private void take(float x, float y, float z, float u, float v, int overlay, int light, float nx, float ny, float nz) {
            p[n] = new Vector3f(x, y, z); this.u[n] = u; this.v[n] = v; this.overlay = overlay; this.light = light; this.nx = nx; this.ny = ny; this.nz = nz;
            if (++n < 4) return;
            n = 0; Vector3f normal = new Vector3f(nx, ny, nz);
            for (Bend bend : bends) {
                for (int i = 0; i < 4; i++) bend.from.transformPosition(p[i], q[i]);
                if (!bend.mine(q)) continue;
                int below = 0; for (Vector3f c : q) if (c.y > bend.at) below++;
                if (below == 0) break;
                Vector3f turned = bend.turn.transform(new Vector3f(normal)).normalize();
                if (below == 4) { for (int i = 0; i < 4; i++) { bend.below(q[i]); emit(bend.to.transformPosition(q[i]), this.u[i], this.v[i], turned); } return; }
                Vector3f[] seam = new Vector3f[4]; float[] su = new float[4], sv = new float[4];
                for (int i = 0; i < 4; i++) {
                    int j = (q[(i + 1) % 4].y > bend.at) != (q[i].y > bend.at) ? (i + 1) % 4 : (i + 3) % 4; float k = (bend.at - q[i].y) / (q[j].y - q[i].y); su[i] = this.u[i] + (this.u[j] - this.u[i]) * k; sv[i] = this.v[i] + (this.v[j] - this.v[i]) * k; seam[i] = bend.to.transformPosition(bend.seam(q[i]));
                }
                boolean[] low = new boolean[4]; for (int i = 0; i < 4; i++) low[i] = q[i].y > bend.at;
                for (int i = 0; i < 4; i++) if (low[i]) emit(seam[i], su[i], sv[i], normal); else emit(p[i], this.u[i], this.v[i], normal);
                for (int i = 0; i < 4; i++) if (low[i]) { bend.below(q[i]); emit(bend.to.transformPosition(q[i]), this.u[i], this.v[i], turned); } else emit(seam[i], su[i], sv[i], turned);
                return;
            }
            for (int i = 0; i < 4; i++) emit(p[i], this.u[i], this.v[i], normal);
        }
    }

    /** moves all it is given: a cape or wings that have to follow the chest */
    private static final class Shifted implements VertexConsumer {
        private final VertexConsumer out; private final Matrix4f m; private final Matrix3f turn; private final Vector3f p = new Vector3f(), d = new Vector3f();
        Shifted(VertexConsumer out, Matrix4f m) { this.out = out; this.m = m; turn = new Matrix3f(m); }
        @Override public void addVertex(float x, float y, float z, int color, float u, float v, int overlay, int light, float nx, float ny, float nz) { m.transformPosition(p.set(x, y, z)); turn.transform(d.set(nx, ny, nz)); out.addVertex(p.x, p.y, p.z, color, u, v, overlay, light, d.x, d.y, d.z); }
        @Override public VertexConsumer addVertex(float x, float y, float z) { return out.addVertex(x, y, z); }
        @Override public VertexConsumer setColor(int r, int g, int b, int a) { return out.setColor(r, g, b, a); }
        @Override public VertexConsumer setUv(float u, float v) { return out.setUv(u, v); }
        @Override public VertexConsumer setUv1(int u, int v) { return out.setUv1(u, v); }
        @Override public VertexConsumer setUv2(int u, int v) { return out.setUv2(u, v); }
        @Override public VertexConsumer setNormal(float x, float y, float z) { return out.setNormal(x, y, z); }
    }

    // ---------------------------------------------------------------- inspecting

    private static final KeyMapping INSPECT_KEY = new KeyMapping("Inspect Weapon", GLFW.GLFW_KEY_N, "key.categories.gameplay");

    @SubscribeEvent
    public static void onKeys(RegisterKeyMappingsEvent event) { event.register(INSPECT_KEY); }

    /** the player's own weapon, looked at from all sides with both hands. Only on the player's own screen */
    @EventBusSubscriber(bus = EventBusSubscriber.Bus.GAME, value = Dist.CLIENT)
    public static final class Inspect {
        private static Weapon weapon; private static Item item; private static long start = -1, end = -1; private static float stopped; private static boolean asked;
        /** what the view stands on in this frame, before the hand is put in its place, and how far the arm is lowered */
        private static Matrix4f base; private static Matrix3f baseNormal; private static float lowered;
        private static Item before; private static boolean offhand; private static long offhandSince;
        private static int rest, slot; private static boolean again; private static float yaw, pitch; private static Vec3 place = Vec3.ZERO; private static int hurt;

        private Inspect() {}

        /** 0: nothing of it is seen, 1: only the clip */
        static float weight(Weapon of, long now) {
            if (weapon == null || of != weapon) return 0;
            if (end < 0 && now - start >= weapon.inspect.length * 1000) { end = now; stopped = weapon.inspect.length; }
            float k = Math.min(1, (now - start) / INTO_INSPECT); k = k * k * (3 - 2 * k);
            if (end >= 0) { float g = 1 - (now - end) / OUT_OF_INSPECT; if (g <= 0) { weapon = null; return 0; } k *= g * g * (3 - 2 * g); }
            return k;
        }

        /** when it is broken off the hands slow down while they leave */
        static float second(long now) { return end < 0 ? (now - start) / 1000F : Math.min(weapon.inspect.length, stopped + Math.min(.06F, (now - end) / 1000F * .5F)); }

        static void remember(PoseStack.Pose pose, float low) { base = new Matrix4f(pose.pose()); baseNormal = new Matrix3f(pose.normal()); lowered = low; }

        /** 0: the left hand has the sheath, 1: what the player holds in the other hand is in use and has come up in its place */
        static float offhand(long now) { float k = Math.min(1, (now - offhandSince) / 160F); k = k * k * (3 - 2 * k); return offhand ? k : 1 - k; }

        private static void tickStance(Minecraft mc, LocalPlayer player, Item held) {
            boolean use = !player.getOffhandItem().isEmpty() && (player.isUsingItem() && player.getUsedItemHand() == InteractionHand.OFF_HAND || player.swinging && player.swingingArm == InteractionHand.OFF_HAND || offhand && Util.getMillis() - offhandSince < 700);
            if (use != offhand) { offhand = use; offhandSince = Util.getMillis(); }
            if (held != before) { Weapon w = ITEMS.containsKey(held) ? AnimatedWeapons.weapon(held) : null; Play p = Play.ALL.get(player); if (p != null && w != null && w.stance != null) p.take(w, Util.getMillis()); }
            before = held;
        }

        static void stop() {
            if (weapon == null || end >= 0) return;
            long now = Util.getMillis(); stopped = Math.min(weapon.inspect.length, (now - start) / 1000F); end = now;
        }

        private static void begin(Weapon w, Item of, boolean byKey) { weapon = w; item = of; start = Util.getMillis(); end = -1; asked = byKey; }

        private static void tick() {
            Minecraft mc = Minecraft.getInstance(); LocalPlayer player = mc.player;
            if (player == null) { weapon = null; rest = 0; return; }
            Item held = player.getMainHandItem().getItem(); Vec3 at = player.position();
            boolean moved = at.distanceToSqr(place) > 1e-5, turned = Math.abs(player.getYRot() - yaw) > .05F || Math.abs(player.getXRot() - pitch) > .05F;
            boolean busy = player.swinging || player.isUsingItem() || mc.options.keyAttack.isDown() || mc.options.keyUse.isDown() || player.hurtTime > hurt || player.isSleeping() || player.isAutoSpinAttack()
                || mc.screen != null || player.getInventory().selected != slot, outside = !mc.options.getCameraType().isFirstPerson() || mc.getCameraEntity() != player;
            place = at; yaw = player.getYRot(); pitch = player.getXRot(); hurt = player.hurtTime; slot = player.getInventory().selected;
            boolean key = false; while (INSPECT_KEY.consumeClick()) key = true;
            tickStance(mc, player, held); Play play = Play.ALL.get(player); boolean stance = play != null && play.weapon != null && play.weapon.stance != null && ITEMS.containsKey(held) && AnimatedWeapons.weapon(held) == play.weapon;
            if (!stance || !play.weapon.stance.body.containsKey("inspect")) busy |= outside; // seen from outside only where the clip has a body
            if (stance && play.name.equals("inspect")) {
                rest = 0; again = true;
                if (busy || (asked ? player.isSprinting() : moved)) { if (!player.swinging) play.go("hold_sheathed", OUT_OF_INSPECT, Util.getMillis()); again = false; }
                return;
            }
            if (weapon != null && end < 0) {
                rest = 0; again = true;
                // whoever pressed the key may walk on with it, but not run
                if (busy || held != item || (asked ? player.isSprinting() : moved)) { stop(); again = false; }
                return;
            }
            rest = busy || moved || turned ? 0 : rest + 1;
            if (rest == 0) again = false;
            boolean itself = INSPECT_AFTER > 0 && rest >= (again ? INSPECT_AGAIN : INSPECT_AFTER) * 20;
            if (busy || !key && !itself || !ITEMS.containsKey(held)) return;
            if (stance) { if (play.name.equals("hold_sheathed") && play.weapon.stance.eyes.containsKey("inspect")) { asked = key; play.go("inspect", INTO_INSPECT, Util.getMillis()); rest = 0; } return; }
            Weapon w = AnimatedWeapons.weapon(held);
            if (w != null && w.inspect != null && (player.getMainArm() == HumanoidArm.RIGHT || w.swingLeft == null)) { begin(w, held, key); rest = 0; }
        }

        @SubscribeEvent
        public static void onTick(ClientTickEvent.Post event) { tick(); }

        /** both hands are needed: what the other one holds sinks out of the picture and comes back */
        @SubscribeEvent
        public static void onHand(RenderHandEvent event) {
            if (event.getHand() != InteractionHand.OFF_HAND) return;
            Item held = Minecraft.getInstance().player == null ? null : Minecraft.getInstance().player.getMainHandItem().getItem(); Weapon main = held != null && ITEMS.containsKey(held) ? AnimatedWeapons.weapon(held) : null;
            if (main != null && main.stance != null) { if (!main.stance.both()) return; float k = 1 - offhand(Util.getMillis()); if (k >= 1) event.setCanceled(true); else event.getPoseStack().translate(0, -k, 0); return; }
            if (weapon == null) return;
            float k = weight(weapon, Util.getMillis());
            if (k >= 1) event.setCanceled(true); else event.getPoseStack().translate(0, -k, 0);
        }

        @SubscribeEvent
        public static void onUse(InputEvent.InteractionKeyMappingTriggered event) { if (event.isUseItem()) Play.used = Util.getMillis(); }

        @SubscribeEvent
        public static void onPlayer(RenderPlayerEvent.Pre event) { Outside.draw(event); }

        /** one arm of the player with its own skin. The path says where the middle of the fist is, and how the arm is turned */
        static void arm(Path[] all, boolean right, float second, float weight, boolean mirror, MultiBufferSource buffers, int light) {
            Path path = Path.now(all, -1, second); if (path == null) return;
            Vector3f at = new Vector3f(); Quaternionf turn = new Quaternionf(); path.at(second, at, turn);
            if (end >= 0) at.add(turn.transform(new Vector3f(0, -12 * (1 - weight), 0))).add(0, -5 * (1 - weight), 0); // back along the arm and out of the picture
            arm(at, turn, right, mirror, buffers, light);
        }

        static void arm(Vector3f at, Quaternionf turn, boolean right, boolean mirror, MultiBufferSource buffers, int light) {
            LocalPlayer player = Minecraft.getInstance().player; if (player == null || player.isInvisible()) return;
            if (mirror) { at.x = -at.x; turn.y = -turn.y; turn.z = -turn.z; right = !right; }
            PoseStack pose = new PoseStack(); pose.last().pose().set(base); pose.last().normal().set(baseNormal);
            boolean slim = player.getSkin().model() == PlayerSkin.Model.SLIM;
            int side = right ? 1 : -1;
            pose.translate(at.x / 16, at.y / 16, at.z / 16); pose.mulPose(turn); pose.translate(side * (slim ? .5F : 1) / 16, -8 / 16F, 0);
            // the game hangs the arm at the shoulder and leans it out a little: take that back
            pose.mulPose(new Quaternionf().rotationZ(side * -.1F)); pose.translate(side * 5 / 16F, (slim ? -2.5F : -2) / 16F, 0);
            PlayerRenderer renderer = (PlayerRenderer) Minecraft.getInstance().getEntityRenderDispatcher().<AbstractClientPlayer>getRenderer(player);
            ResourceLocation skin = player.getSkin().texture();
            if (right) renderer.renderRightHand(pose, buffers, light, skin, player.isModelPartShown(PlayerModelPart.RIGHT_SLEEVE)); else renderer.renderLeftHand(pose, buffers, light, skin, player.isModelPartShown(PlayerModelPart.LEFT_SLEEVE));
        }
    }

    // ---------------------------------------------------------------- drawing

    private static final class Renderer implements SpecialModelRenderer<Shown> {
        private static Renderer instance;
        /** reused from item to item, everything here happens on the render thread */
        private float[] pose = new float[0], places = new float[0], inspected = new float[0]; private final float[] root = new float[12], other = new float[12]; private final Vector3f spot = new Vector3f(); private final Quaternionf turn = new Quaternionf(), was = new Quaternionf(); private final float[] m = new float[9], p = new float[12];

        static Renderer get() { return instance == null ? instance = new Renderer() : instance; }

        @Override public Shown extractArgument(ItemStack stack) { return new Shown(stack, null); }

        @Override public void render(Shown shown, ItemDisplayContext context, PoseStack stackPose, MultiBufferSource buffers, int light, int overlay, boolean foil) {
            ItemStack stack = shown.stack(); LivingEntity who = shown.holder();
            Weapon weapon = weapon(stack.getItem());
            if (weapon == null) return;
            boolean left = context == ItemDisplayContext.FIRST_PERSON_LEFT_HAND || context == ItemDisplayContext.THIRD_PERSON_LEFT_HAND;
            boolean held = left || context == ItemDisplayContext.FIRST_PERSON_RIGHT_HAND || context == ItemDisplayContext.THIRD_PERSON_RIGHT_HAND;
            long now = Util.getMillis();
            if (spots.length < weapon.bones) spots = new Spot[weapon.bones];
            java.util.Arrays.fill(spots, null);
            if (weapon.stance != null && who instanceof AbstractClientPlayer player && stance(weapon, player, context, now, buffers, light)) {
                paint(weapon, stack, context, now, buffers, light, overlay);
                return;
            }
            if (pose.length < weapon.bones * 9) { pose = new float[weapon.bones * 9]; inspected = new float[weapon.bones * 9]; places = new float[weapon.bones * STEP]; }
            if (held && who != null) AnimatedWeapons.pose(weapon, who, left, context == ItemDisplayContext.THIRD_PERSON_RIGHT_HAND || context == ItemDisplayContext.THIRD_PERSON_LEFT_HAND, now, pose); else idle(weapon, now, pose);
            // the game turns the right hand's position round for the left hand but not the weapon, so an axe would look backwards:
            // draw the mirror image, unless the weapon was made for the left hand and has a swing of its own for it
            float seen = 0;
            if (Inspect.base != null && who == Minecraft.getInstance().player && who != null && context == (who.getMainArm() == HumanoidArm.LEFT ? ItemDisplayContext.FIRST_PERSON_LEFT_HAND : ItemDisplayContext.FIRST_PERSON_RIGHT_HAND)) seen = Inspect.weight(weapon, now);
            if (seen > 0) {
                float second = Inspect.second(now); Clip clip = weapon.inspect; idle(weapon, now, places); weapon.poseOver(clip, second, places, inspected);
                boolean leaving = Inspect.end >= 0;
                for (int i = 0; i < weapon.rest.length; i++) {
                    if (leaving && i % 9 > 5 && (weapon.snap[i / 9] || inspected[i] < .01F && pose[i] > .01F)) continue; // broken off: what the clip had put away is back at once
                    float step = inspected[i] - pose[i]; if (i % 9 < 3 && seen < 1) step -= 360 * Math.round(step / 360);
                    pose[i] += step * seen;
                }
                Matrix4f a = Inspect.base; Matrix3f n = Inspect.baseNormal; // everything is worked out for the right hand and mirrored as a whole for the left one
                if (left) { a = new Matrix4f(a).scale(-1, 1, 1); n = new Matrix3f(n).scale(-1, 1, 1); }
                for (Path f : clip.frames) if (f.bone >= 0 && Path.now(clip.frames, f.bone, second) == f) spots[f.bone] = new Spot(f, second, weapon.hidden[f.bone] ? 1 : seen);
                Inspect.arm(clip.right, true, second, seen, left, buffers, light); Inspect.arm(clip.left, false, second, seen, left, buffers, light);
                resting(weapon.transforms.getTransform(ItemDisplayContext.FIRST_PERSON_RIGHT_HAND), Inspect.lowered); Path whole = Path.now(clip.frames, -1, second);
                if (whole != null) { mix(root, 0, new Spot(whole, second, seen), other); System.arraycopy(other, 0, root, 0, 12); }
                place(weapon, a, n, 0, 0, 0);
            } else {
                java.util.Arrays.fill(root, 0); root[0] = left && weapon.swingLeft == null ? -1 : 1; root[5] = root[10] = 1;
                // the item's corner lies at 0,0,0 here; the model stands in the middle of the block, 1/100 up as GeckoLib puts it
                place(weapon, stackPose.last().pose(), stackPose.last().normal(), .5F, .51F, .5F);
            }
            paint(weapon, stack, context, now, buffers, light, overlay);
        }

        private Spot[] spots = new Spot[0];

        /** a place before the eye that takes a bone out of the hands of its parents, weight 0..1 */
        private static final class Spot {
            final Vector3f at = new Vector3f(); final Quaternionf turn = new Quaternionf(); final float size, weight; final float[] grip;
            Spot(Path path, float second, float weight) { size = path.at(second, at, turn); grip = path.grip; this.weight = weight; }
            Spot(float[] v, int s, float[] grip) { at.set(v[s], v[s + 1], v[s + 2]); turn.set(v[s + 3], v[s + 4], v[s + 5], v[s + 6]); size = v[s + 7]; weight = 1; this.grip = grip; }
        }

        /** false: not drawn here, it is drawn like any other weapon */
        private boolean stance(Weapon w, AbstractClientPlayer who, ItemDisplayContext context, long now, MultiBufferSource buffers, int light) {
            boolean lefty = who.getMainArm() == HumanoidArm.LEFT, eyes = context == (lefty ? ItemDisplayContext.FIRST_PERSON_LEFT_HAND : ItemDisplayContext.FIRST_PERSON_RIGHT_HAND) && Inspect.base != null && who == Minecraft.getInstance().player;
            boolean outside = context == (lefty ? ItemDisplayContext.THIRD_PERSON_LEFT_HAND : ItemDisplayContext.THIRD_PERSON_RIGHT_HAND) && Outside.running && Outside.who == who && Outside.body != null && Outside.play.weapon == w;
            if (!eyes && !outside) return false;
            if (places.length < w.bones * STEP) { inspected = new float[w.bones * 9]; places = new float[w.bones * STEP]; }
            Play play = eyes ? Play.of(who, w, now) : Outside.play; Play.View view = eyes ? play.eyes : play.body; if (eyes) view.show(now); else buffers = Outside.raw;
            float[] v = eyes ? java.util.Arrays.copyOf(view.v, 32) : Outside.room.clone(); Matrix4f a; Matrix3f n; boolean both = w.stance.both();
            if (eyes) {
                float up = Math.min(1, (now - play.taken) / 250F), low = 18 * (1 - up) * (1 - up) + 20 * Inspect.lowered, aside = both ? 22 * Inspect.offhand(now) : 0; a = new Matrix4f(Inspect.base); n = new Matrix3f(Inspect.baseNormal);
                for (int s = 0; s < 32; s += 8) v[s + 1] -= low;
                if (aside > 0) { v[9] -= aside; v[25] -= aside; if (view.inside) v[1] -= aside; }
                Inspect.arm(new Vector3f(v[16], v[17], v[18]), new Quaternionf(v[19], v[20], v[21], v[22]), true, lefty, buffers, light);
                if (v[31] > 0 && aside < 22) Inspect.arm(new Vector3f(v[24], v[25], v[26]), new Quaternionf(v[27], v[28], v[29], v[30]), false, lefty, buffers, light);
                if (lefty) { a.scale(-1, 1, 1); n.scale(-1, 1, 1); }
            } else {
                a = Outside.body; n = Outside.bodyNormal;
                if (both && !who.getOffhandItem().isEmpty() && w.stance.hip != null) { float[] was = v.clone(); System.arraycopy(Outside.hip, 0, v, 8, 8); if (view.inside) Play.follow(v, 0, was, v.clone(), 8); }
            }
            if (view.past != null) for (Path f : view.past.frames) if (f.bone >= 0 && w.hidden[f.bone] && !view.clip.own[f.bone] && Path.now(view.past.frames, f.bone, view.pastSecond) == f) spots[f.bone] = new Spot(f, view.pastSecond, 1);
            for (Path f : view.clip.frames) if (f.bone >= 0 && w.hidden[f.bone] && Path.now(view.clip.frames, f.bone, view.second) == f) spots[f.bone] = new Spot(f, view.second, 1);
            java.util.Arrays.fill(root, 0); root[0] = root[5] = root[10] = 1;
            if (w.stance.blade >= 0) spots[w.stance.blade] = new Spot(v, 0, view.grips[0]); else { mix(root, 0, new Spot(v, 0, view.grips[0]), other); System.arraycopy(other, 0, root, 0, 12); }
            if (w.stance.sheath >= 0) spots[w.stance.sheath] = new Spot(v, 8, view.grips[1]);
            float[] mine = pose; pose = view.pose;
            place(w, a, n, 0, 0, 0); pose = mine;
            return true;
        }

        private static VertexConsumer foil(MultiBufferSource buffers, RenderType type, boolean foil) { return ItemRenderer.getFoilBuffer(buffers, type, false, foil); }

        private void paint(Weapon weapon, ItemStack stack, ItemDisplayContext context, long now, MultiBufferSource buffers, int light, int overlay) {
            int frame = weapon.timeline[(int) (now / 50 % weapon.timeline.length)]; boolean inventory = context == ItemDisplayContext.GUI, flatView = RenderSystem.getProjectionMatrix().m33() > .5F;
            draw(weapon, foil(buffers, weapon.body, stack.hasFoil()), false, frame, inventory, flatView, light, overlay);
            if (weapon.glows) draw(weapon, buffers.getBuffer(weapon.light), true, frame, inventory, flatView, LightTexture.FULL_BRIGHT, OverlayTexture.NO_OVERLAY);
        }

        /** for each bone: 0..11 its place in the model, 12..23 its place on the screen side, 24..32 the turn of the directions, 33 whether it is mirrored, 34 whether it can be seen */
        private static final int STEP = 35;

        /** where the model lies in the resting right hand, before the eye in 1/16 block */
        private void resting(ItemTransform t, float lowered) {
            Matrix4f h = new Matrix4f().translation(8.96F + t.translation.x() * 16, -8.32F - lowered * 16 + t.translation.y() * 16, -11.52F + t.translation.z() * 16)
                .rotate(new Quaternionf().rotationXYZ((float) Math.toRadians(t.rotation.x()), (float) Math.toRadians(t.rotation.y()), (float) Math.toRadians(t.rotation.z()))).scale(t.scale.x(), t.scale.y(), t.scale.z()).translate(0, .16F, 0);
            root[0] = h.m00(); root[1] = h.m10(); root[2] = h.m20(); root[3] = h.m30(); root[4] = h.m01(); root[5] = h.m11(); root[6] = h.m21(); root[7] = h.m31(); root[8] = h.m02(); root[9] = h.m12(); root[10] = h.m22(); root[11] = h.m32();
        }

        /** out: between the frame p (three rows of four) and the place on the path */
        private void mix(float[] p, int i, Spot path, float[] out) {
            float weight = path.weight, size = path.size, gx = path.grip[0], gy = path.grip[1], gz = path.grip[2]; spot.set(path.at); turn.set(path.turn);
            if (weight < 1) {
                float old = (float) Math.sqrt(p[i] * p[i] + p[i + 4] * p[i + 4] + p[i + 8] * p[i + 8]);
                if (old > 1e-5F) {
                    was.setFromUnnormalized(new Matrix3f(p[i], p[i + 4], p[i + 8], p[i + 1], p[i + 5], p[i + 9], p[i + 2], p[i + 6], p[i + 10])); was.slerp(turn, weight, turn); size = old + (size - old) * weight;
                    spot.set(blend(p, i, gx, gy, gz, spot.x, weight), blend(p, i + 4, gx, gy, gz, spot.y, weight), blend(p, i + 8, gx, gy, gz, spot.z, weight));
                }
            }
            Matrix3f r = turn.get(new Matrix3f()); float s = size;
            out[0] = r.m00 * s; out[1] = r.m10 * s; out[2] = r.m20 * s; out[4] = r.m01 * s; out[5] = r.m11 * s; out[6] = r.m21 * s; out[8] = r.m02 * s; out[9] = r.m12 * s; out[10] = r.m22 * s;
            for (int k = 0; k < 12; k += 4) out[k + 3] = (k == 0 ? spot.x : k == 4 ? spot.y : spot.z) - (out[k] * gx + out[k + 1] * gy + out[k + 2] * gz);
        }

        private static float blend(float[] p, int row, float x, float y, float z, float to, float weight) { float from = p[row] * x + p[row + 1] * y + p[row + 2] * z + p[row + 3]; return from + (to - from) * weight; }

        /** a, n: the space all this hangs in. spots: see there */
        private void place(Weapon w, Matrix4f a, Matrix3f n, float mx, float my, float mz) {
            float[] o = places;
            for (int b = 0; b < w.bones; b++) {
                int at = b * STEP, k = b * 9, up = w.parent[b] < 0 ? 0 : w.parent[b] * STEP; float[] u = w.parent[b] < 0 ? root : o; float px = w.pivot[b * 3], py = w.pivot[b * 3 + 1], pz = w.pivot[b * 3 + 2];
                double rx = Math.toRadians(pose[k]), ry = Math.toRadians(pose[k + 1]), rz = Math.toRadians(pose[k + 2]);
                float cx = (float) Math.cos(rx), sx = (float) Math.sin(rx), cy = (float) Math.cos(ry), sy = (float) Math.sin(ry), cz = (float) Math.cos(rz), sz = (float) Math.sin(rz);
                float x = pose[k + 6], y = pose[k + 7], z = pose[k + 8];
                m[0] = cz * cy * x; m[1] = (cz * sy * sx - sz * cx) * y; m[2] = (cz * sy * cx + sz * sx) * z;
                m[3] = sz * cy * x; m[4] = (sz * sy * sx + cz * cx) * y; m[5] = (sz * sy * cx - cz * sx) * z;
                m[6] = -sy * x; m[7] = cy * sx * y; m[8] = cy * cx * z;
                float tx = px + pose[k + 3] - (m[0] * px + m[1] * py + m[2] * pz), ty = py + pose[k + 4] - (m[3] * px + m[4] * py + m[5] * pz), tz = pz + pose[k + 5] - (m[6] * px + m[7] * py + m[8] * pz);
                if (spots[b] != null) { mix(u, up, spots[b], other); u = other; up = 0; }
                for (int r = 0; r < 3; r++) {
                    int q = at + r * 4; float e = u[up + r * 4], v = u[up + r * 4 + 1], s = u[up + r * 4 + 2];
                    o[q] = e * m[0] + v * m[3] + s * m[6]; o[q + 1] = e * m[1] + v * m[4] + s * m[7]; o[q + 2] = e * m[2] + v * m[5] + s * m[8]; o[q + 3] = e * tx + v * ty + s * tz + u[up + r * 4 + 3];
                }
                float a0 = o[at], a1 = o[at + 1], a2 = o[at + 2], b0 = o[at + 4], b1 = o[at + 5], b2 = o[at + 6], c0 = o[at + 8], c1 = o[at + 9], c2 = o[at + 10];
                o[at + 34] = a0 * a0 + a1 * a1 + a2 * a2 + b0 * b0 + b1 * b1 + b2 * b2 + c0 * c0 + c1 * c1 + c2 * c2 < 1e-5F ? 0 : 1;
                // directions turn with the cofactors, that stays right when a bone is squeezed or mirrored
                float d0 = b1 * c2 - b2 * c1, d1 = b2 * c0 - b0 * c2, d2 = b0 * c1 - b1 * c0, e0 = a2 * c1 - a1 * c2, e1 = a0 * c2 - a2 * c0, e2 = a1 * c0 - a0 * c1, f0 = a1 * b2 - a2 * b1, f1 = a2 * b0 - a0 * b2, f2 = a0 * b1 - a1 * b0;
                float sign = a0 * d0 + a1 * d1 + a2 * d2 < 0 ? -1 : 1;
                direction(o, at + 24, n.m00, n.m10, n.m20, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
                direction(o, at + 27, n.m01, n.m11, n.m21, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
                direction(o, at + 30, n.m02, n.m12, n.m22, sign, d0, d1, d2, e0, e1, e2, f0, f1, f2);
                row(o, at + 12, at, a.m00(), a.m10(), a.m20(), a.m30() + a.m00() * mx + a.m10() * my + a.m20() * mz); row(o, at + 16, at, a.m01(), a.m11(), a.m21(), a.m31() + a.m01() * mx + a.m11() * my + a.m21() * mz);
                row(o, at + 20, at, a.m02(), a.m12(), a.m22(), a.m32() + a.m02() * mx + a.m12() * my + a.m22() * mz);
                o[at + 33] = a.determinant3x3() < 0 ? -sign : sign;
            }
        }

        private static void row(float[] o, int to, int at, float x, float y, float z, float w) {
            for (int c = 0; c < 4; c++) o[to + c] = (x * o[at + c] + y * o[at + 4 + c] + z * o[at + 8 + c]) / 16;
            o[to + 3] += w;
        }

        private static void direction(float[] o, int to, float x, float y, float z, float sign, float d0, float d1, float d2, float e0, float e1, float e2, float f0, float f1, float f2) {
            o[to] = sign * (x * d0 + y * e0 + z * f0); o[to + 1] = sign * (x * d1 + y * e1 + z * f1); o[to + 2] = sign * (x * d2 + y * e2 + z * f2);
        }

        private void draw(Weapon w, VertexConsumer out, boolean glow, int frame, boolean inventory, boolean flatView, int light, int overlay) {
            float[] o = places;
            for (int b = 0; b < w.bones; b++) {
                int at = b * STEP; Faces f = w.faces[b];
                if (o[at + 34] == 0) continue;
                int[] which = glow ? f.glow : f.base;
                for (int i = 0; i < f.count; i++) {
                    if (which[i] < 0) continue;
                    int[] places = w.sprites[which[i]]; int s = places.length == 2 ? 0 : frame * 2;
                    if (places[s] < 0) continue; // nothing painted there in this frame
                    for (int c = 0; c < 4; c++) {
                        float x = f.corners[i * 12 + c * 3], y = f.corners[i * 12 + c * 3 + 1], z = f.corners[i * 12 + c * 3 + 2];
                        p[c * 3] = o[at + 12] * x + o[at + 13] * y + o[at + 14] * z + o[at + 15]; p[c * 3 + 1] = o[at + 16] * x + o[at + 17] * y + o[at + 18] * z + o[at + 19]; p[c * 3 + 2] = o[at + 20] * x + o[at + 21] * y + o[at + 22] * z + o[at + 23];
                    }
                    int side = f.side[i]; boolean towards = true;
                    if (side > 1 || inventory) {
                        float ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2], bx = p[9] - p[0], by = p[10] - p[1], bz = p[11] - p[2], nz = ax * by - ay * bx;
                        float to = flatView ? nz : -((ay * bz - az * by) * p[0] + (az * bx - ax * bz) * p[1] + nz * p[2]); // seen from the front or from the eye at 0,0,0
                        towards = to * o[at + 33] >= 0;
                        if (!towards && (side == 0 || side >= 6)) continue;
                    }
                    float ox = f.normals[i * 3], oy = f.normals[i * 3 + 1], oz = f.normals[i * 3 + 2];
                    float nx = o[at + 24] * ox + o[at + 25] * oy + o[at + 26] * oz, ny = o[at + 27] * ox + o[at + 28] * oy + o[at + 29] * oz, nz = o[at + 30] * ox + o[at + 31] * oy + o[at + 32] * oz;
                    float length = (float) Math.sqrt(nx * nx + ny * ny + nz * nz);
                    if (length < 1e-9F) { ny = 1; length = 1; }
                    if (!towards && side >= 4) length = -length; // a plane is lit on the side one sees
                    nx /= length; ny /= length; nz /= length; float du = places[s] * w.texelU, dv = places[s + 1] * w.texelV;
                    for (int c = 0; c < 4; c++) {
                        out.addVertex(p[c * 3], p[c * 3 + 1], p[c * 3 + 2], -1, f.uv[i * 8 + c * 2] + du, f.uv[i * 8 + c * 2 + 1] + dv, overlay, light, nx, ny, nz);
                    }
                }
            }
        }
    }
}
