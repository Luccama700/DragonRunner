// Ends of other seeds beside a server's own, each with its island, crystals, cages and dragon: so two versions can be
// tried side by side, on another End each time, and no try has to put an old one back. For the console:
//   manyends make <name> <seed>     makes minecraft:<name>
//   manyends drop <name>            lets it go, unsaved
//   manyends gate <player> <name>   the end portals of the overworld lead this player to that End, on to its platform
// Built by end_world.js and handed to the server with --add-plugin: nothing of it stays in the server's folder.
import net.kyori.adventure.util.TriState;
import org.bukkit.Bukkit;
import org.bukkit.GameRule;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.plugin.java.JavaPlugin;
import java.util.HashMap;
import java.util.Map;

public final class ManyEnds extends JavaPlugin implements Listener {
    private final Map<String, String> gates = new HashMap<>();

    @Override public void onEnable() { getServer().getPluginManager().registerEvents(this, this); }

    @EventHandler public void onPortal(PlayerPortalEvent event) {
        String name = gates.get(event.getPlayer().getName());
        if (name == null || event.getCause() != PlayerTeleportEvent.TeleportCause.END_PORTAL || event.getFrom().getWorld().getEnvironment() != World.Environment.NORMAL) return;
        World world = Bukkit.getWorld(NamespacedKey.minecraft(name));
        if (world == null) return;
        // the platform as the game lays it: five by five of obsidian under 100, 49, 0, and three high of air
        for (int x = 98; x <= 102; x++) for (int z = -2; z <= 2; z++) for (int y = 48; y <= 51; y++) world.getBlockAt(x, y, z).setType(y == 48 ? Material.OBSIDIAN : Material.AIR);
        event.setTo(new Location(world, 100.5, 49, 0.5, 90, 0));
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length < 2) return false;
        if (args[0].equals("make")) {
            World world = Bukkit.createWorld(WorldCreator.ofNameAndKey(args[1], NamespacedKey.minecraft(args[1])).seed(Long.parseLong(args[2]))
                .environment(World.Environment.THE_END).generateStructures(true).keepSpawnLoaded(TriState.FALSE));
            world.setAutoSave(false);
            world.setGameRule(GameRule.KEEP_INVENTORY, false);
            world.setDifficulty(Bukkit.getWorlds().get(0).getDifficulty());
            sender.sendMessage("made " + world.getKey() + " fight " + (world.getEnderDragonBattle() != null));
        } else if (args[0].equals("gate")) {
            gates.put(args[1], args[2]);
            sender.sendMessage("gate set");
        } else {
            World world = Bukkit.getWorld(NamespacedKey.minecraft(args[1]));
            sender.sendMessage(world != null && Bukkit.unloadWorld(world, false) ? "dropped" : "not dropped");
        }
        return true;
    }
}
