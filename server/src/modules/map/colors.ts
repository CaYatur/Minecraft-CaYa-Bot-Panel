/** Made by scripts/make-map-colors.cjs: block name and its average colour from above. */
const DATA =
  "acacia_button:a85a32 acacia_door:a85f3d acacia_fence:a85a32 acacia_fence_gate:a85a32 acacia_leaves:396521 acacia_log:975937 acacia_planks:a85a32 " +
  "acacia_pressure_plate:a85a32 acacia_sapling:777618 acacia_slab:a85a32 acacia_stairs:a85a32 acacia_trapdoor:9d5733 acacia_wood:676157 " +
  "activator_rail:73574a allium:9f89b8 amethyst_block:8662bf amethyst_cluster:a47fcf ancient_debris:5f423a andesite:888889 andesite_slab:888889 " +
  "andesite_stairs:888889 andesite_wall:888889 anvil:494949 attached_melon_stem:8e8e8e attached_pumpkin_stem:8b8b8b azalea:667d30 azalea_leaves:5a732c " +
  "azure_bluet:a9cd7f bamboo:5c5924 bamboo_block:8b8e3e bamboo_button:5c5924 bamboo_door:bfab51 bamboo_fence:cfba59 bamboo_fence_gate:ceba57 " +
  "bamboo_mosaic:beaa4e bamboo_mosaic_slab:beaa4e bamboo_mosaic_stairs:beaa4e bamboo_planks:c1ad50 bamboo_pressure_plate:5c5924 bamboo_slab:5c5924 " +
  "bamboo_stairs:5c5924 bamboo_trapdoor:c7b355 barrel:87653a basalt:515156 beacon:76ddd7 bedrock:555555 bee_nest:caa04b beehive:9f804e beetroots:428a29 " +
  "bell:fdeb6f big_dripleaf:708e34 big_dripleaf_stem:5b732e birch_button:c0af79 birch_door:dcd2b0 birch_fence:c0af79 birch_fence_gate:c0af79 " +
  "birch_leaves:41542b birch_log:c1b387 birch_planks:c0af79 birch_pressure_plate:c0af79 birch_sapling:80a150 birch_slab:c0af79 birch_stairs:c0af79 " +
  "birch_trapdoor:cfc29d birch_wood:d9d7d2 black_candle:26253a black_carpet:15151a black_concrete:080a0f black_concrete_powder:191b20 " +
  "black_glazed_terracotta:441e20 black_shulker_box:19191e black_stained_glass:191919 black_stained_glass_pane:181818 black_terracotta:251710 " +
  "black_wool:15151a blackstone:2a242a blackstone_slab:2a2429 blackstone_stairs:2a2429 blackstone_wall:2a2429 blast_furnace:515051 blue_candle:394ca1 " +
  "blue_carpet:35399d blue_concrete:2d2f8f blue_concrete_powder:4649a7 blue_glazed_terracotta:2f418b blue_ice:74a8fd blue_orchid:2fa3a8 " +
  "blue_shulker_box:2c2e8c blue_stained_glass:324bb1 blue_stained_glass_pane:3049ab blue_terracotta:4a3c5b blue_wool:35399d bone_block:d2ceb3 " +
  "bookshelf:755f3c brain_coral:c65598 brain_coral_block:cf5b9f brain_coral_fan:cb549a brewing_stand:7a6551 brick_block:966153 brick_slab:976253 " +
  "brick_stairs:976253 brick_wall:976253 bricks:976253 brown_candle:704629 brown_carpet:724829 brown_concrete:603c20 brown_concrete_powder:7e5536 " +
  "brown_glazed_terracotta:786a56 brown_mushroom:9a755d brown_mushroom_block:957051 brown_shulker_box:6a4224 brown_stained_glass:664b32 " +
  "brown_stained_glass_pane:614930 brown_terracotta:4d3324 brown_wool:724829 bubble_coral:a118a0 bubble_coral_block:a51aa2 bubble_coral_fan:a0219f " +
  "budding_amethyst:8460bb cactus:567f2b cake:f8dfd6 calcite:dfe0dd calibrated_sculk_sensor:1c4f65 candle:e8c999 carrots:2d6e28 cartography_table:675743 " +
  "carved_pumpkin:965411 cauldron:4a494a cave_vines:5a6d29 cave_vines_plant:586626 chain:333a4a chain_command_block:85a597 cherry_button:e3b3ad " +
  "cherry_door:dfaba5 cherry_fence:e3b3ad cherry_fence_gate:e3b3ad cherry_leaves:e5adc2 cherry_log:b98d89 cherry_planks:e3b3ad " +
  "cherry_pressure_plate:e3b3ad cherry_sapling:a4768f cherry_slab:e3b3ad cherry_stairs:e3b3ad cherry_trapdoor:e2b3ac cherry_wood:37212c chest:a07028 " +
  "chipped_anvil:494949 chiseled_bookshelf:b29159 chiseled_copper:b8654a chiseled_deepslate:363637 chiseled_nether_bricks:2e171b " +
  "chiseled_polished_blackstone:363139 chiseled_quartz_block:e8e3d9 chiseled_red_sandstone:b7611c chiseled_resin_bricks:c95419 chiseled_sandstone:d8cb9b " +
  "chiseled_stone_bricks:787778 chiseled_tuff:5e635b chiseled_tuff_bricks:6f726b chorus_flower:977998 chorus_plant:5e395e clay:a1a6b3 " +
  "closed_eyeblossom:6c6265 coal_block:101010 coal_ore:6a6a69 coarse_dirt:77563b cobbled_deepslate:4d4d51 cobbled_deepslate_slab:4d4d51 " +
  "cobbled_deepslate_stairs:4d4d51 cobbled_deepslate_wall:4d4d51 cobblestone:807f80 cobblestone_slab:807f80 cobblestone_stairs:807f80 " +
  "cobblestone_wall:807f80 cobweb:e5e9ea cocoa:85873e command_block:b5886c comparator:a6a2a0 composter:996334 concrete:828282 conduit:a08c71 " +
  "copper_block:c06c50 copper_bulb:9c5739 copper_door:c16d53 copper_grate:c06c4f copper_ore:7d7e78 copper_trapdoor:bf6a50 cornflower:507993 " +
  "cracked_deepslate_bricks:414141 cracked_deepslate_tiles:353535 cracked_nether_bricks:281418 cracked_polished_blackstone_bricks:2c262c " +
  "cracked_stone_bricks:767676 crafter:706364 crafting_table:78492a creaking_heart:493c36 crimson_button:653147 crimson_door:72374f crimson_fence:653147 " +
  "crimson_fence_gate:653147 crimson_fungus:8d2c1e crimson_hyphae:5d1a1e crimson_nylium:831f1f crimson_planks:653147 crimson_pressure_plate:653147 " +
  "crimson_roots:7e082a crimson_slab:653147 crimson_stairs:653147 crimson_stem:713246 crimson_trapdoor:683348 crying_obsidian:210a3c cut_copper:bf6b51 " +
  "cut_copper_slab:bf6b51 cut_copper_stairs:bf6b51 cut_red_sandstone:bd6620 cut_red_sandstone_slab:bd6620 cut_sandstone:dacea0 cut_sandstone_slab:dacea0 " +
  "cyan_candle:117c7c cyan_carpet:158a91 cyan_concrete:157788 cyan_concrete_powder:25949d cyan_glazed_terracotta:34777d cyan_shulker_box:147987 " +
  "cyan_stained_glass:4b7f98 cyan_stained_glass_pane:497a93 cyan_terracotta:575b5b cyan_wool:158a91 damaged_anvil:484848 dandelion:94ac2b " +
  "dark_oak_button:432b14 dark_oak_door:4d3419 dark_oak_fence:432b14 dark_oak_fence_gate:432b14 dark_oak_leaves:396721 dark_oak_log:442d16 " +
  "dark_oak_planks:432b14 dark_oak_pressure_plate:432b14 dark_oak_sapling:3d5b1f dark_oak_slab:432b14 dark_oak_stairs:432b14 dark_oak_trapdoor:4b3217 " +
  "dark_oak_wood:3c2f1a dark_prismarine:345c4c dark_prismarine_slab:345c4c dark_prismarine_stairs:345c4c daylight_detector:83745f " +
  "daylight_detector_inverted:6a6d71 dead_brain_coral:867d79 dead_brain_coral_block:7c7672 dead_brain_coral_fan:857d79 dead_bubble_coral:857d79 " +
  "dead_bubble_coral_block:847c77 dead_bubble_coral_fan:8d8782 dead_bush:6b4f29 dead_fire_coral:89807c dead_fire_coral_block:847c78 " +
  "dead_fire_coral_fan:7d7673 dead_horn_coral:8f8782 dead_horn_coral_block:867e7a dead_horn_coral_fan:867e79 dead_tube_coral:766f6c " +
  "dead_tube_coral_block:827b78 dead_tube_coral_fan:807a76 deepslate:575759 deepslate_brick_slab:474747 deepslate_brick_stairs:474747 " +
  "deepslate_brick_wall:474747 deepslate_bricks:474747 deepslate_coal_ore:4a4a4c deepslate_copper_ore:5c5d59 deepslate_diamond_ore:536a6b " +
  "deepslate_emerald_ore:4e6858 deepslate_gold_ore:73674e deepslate_iron_ore:6b645f deepslate_lapis_ore:505b73 deepslate_redstone_ore:69494b " +
  "deepslate_tile_slab:373737 deepslate_tile_stairs:373737 deepslate_tile_wall:373737 deepslate_tiles:373737 detector_rail:7b695a diamond_block:62ede4 " +
  "diamond_ore:798d8d diorite:bdbcbd diorite_slab:bdbcbd diorite_stairs:bdbcbd diorite_wall:bdbcbd dirt:866043 dirt_path:947a41 dispenser:7a7a7a " +
  "dragon_egg:0d0910 dripstone_block:866c5d dropper:7a7a7a emerald_block:2acb58 emerald_ore:6c8874 enchanting_table:814b55 end_portal_frame:5b7961 " +
  "end_rod:d0c6bb end_stone:dcdf9e end_stone_brick_slab:dae0a2 end_stone_brick_stairs:dae0a2 end_stone_brick_wall:dae0a2 end_stone_bricks:dae0a2 " +
  "ender_chest:283a3c exposed_chiseled_copper:9b7765 exposed_copper:a17e68 exposed_copper_bulb:876c5a exposed_copper_door:a47b6a " +
  "exposed_copper_grate:a27e69 exposed_copper_trapdoor:a17d69 exposed_cut_copper:9b7a65 exposed_cut_copper_slab:9b7a65 exposed_cut_copper_stairs:9b7a65 " +
  "farmland:8f6747 fern:415b28 fire:d58e35 fire_coral:a7262f fire_coral_block:a4232f fire_coral_fan:9f232e fletching_table:c5b485 flower_pot:7c4535 " +
  "flowering_azalea:707a40 flowering_azalea_leaves:646f3d flowing_lava:d66214 flowing_water:3a62be frogspawn:6e5f57 frosted_ice:8cb5fc furnace:6e6e6e " +
  "gilded_blackstone:382b26 glass:b0d6db glass_pane:aad2d9 glow_lichen:70837a glowstone:ac8354 gold_block:f6d03e gold_ore:91866b granite:956756 " +
  "granite_slab:956756 granite_stairs:956756 granite_wall:956756 grass_block:4d6c2f gravel:847f7f gray_candle:505e61 gray_carpet:3f4448 " +
  "gray_concrete:373a3e gray_concrete_powder:4d5155 gray_glazed_terracotta:535a5e gray_shulker_box:373b3e gray_stained_glass:4b4b4b " +
  "gray_stained_glass_pane:494949 gray_terracotta:3a2a24 gray_wool:3f4448 green_candle:496015 green_carpet:556e1c green_concrete:495b24 " +
  "green_concrete_powder:61772d green_glazed_terracotta:758e43 green_shulker_box:4f6520 green_stained_glass:667f32 green_stained_glass_pane:617a30 " +
  "green_terracotta:4c532a green_wool:556e1c grindstone:8c8c8c hanging_roots:a1735c hardened_clay:985e43 hay_block:a68b0c heavy_core:52565e " +
  "heavy_weighted_pressure_plate:dcdcdc honey_block:fab935 honeycomb_block:e5941e hopper:4c4a4c horn_coral:d1ba3f horn_coral_block:d8c842 " +
  "horn_coral_fan:ceb73d ice:91b7fd infested_chiseled_stone_bricks:787778 infested_cobblestone:807f80 infested_cracked_stone_bricks:767676 " +
  "infested_deepslate:505053 infested_mossy_stone_bricks:737969 infested_stone:7e7e7e infested_stone_bricks:7a7a7a iron_bars:898b88 iron_block:dcdcdc " +
  "iron_chain:333a4a iron_door:c2c1c1 iron_ore:88817b iron_trapdoor:cbcaca jack_o_lantern:d79835 jigsaw:504651 jukebox:5e402f jungle_button:a07351 " +
  "jungle_door:a47855 jungle_fence:a07351 jungle_fence_gate:a07351 jungle_leaves:3c6920 jungle_log:966d47 jungle_planks:a07351 " +
  "jungle_pressure_plate:a07351 jungle_sapling:305111 jungle_slab:a07351 jungle_stairs:a07351 jungle_trapdoor:996e4d jungle_wood:554419 kelp:588e2d " +
  "kelp_plant:57832b ladder:7d6137 lantern:6b5c55 lapis_block:1f438c lapis_ore:6b768d large_amethyst_bud:a17ecb large_fern:415c28 lava:d66214 " +
  "lectern:ae8a53 lever:6f5d43 light_blue_candle:238ac5 light_blue_carpet:3aafd9 light_blue_concrete:2489c7 light_blue_concrete_powder:4ab5d5 " +
  "light_blue_glazed_terracotta:5fa5d1 light_blue_shulker_box:31a4d4 light_blue_stained_glass:6698d7 light_blue_stained_glass_pane:6193d0 " +
  "light_blue_terracotta:716d8a light_blue_wool:3aafd9 light_gray_candle:767970 light_gray_carpet:8e8e87 light_gray_concrete:7d7d73 " +
  "light_gray_concrete_powder:9b9b94 light_gray_glazed_terracotta:90a6a8 light_gray_shulker_box:7c7c73 light_gray_stained_glass:989898 " +
  "light_gray_stained_glass_pane:939393 light_gray_terracotta:876b62 light_gray_wool:8e8e87 light_weighted_pressure_plate:f6d03e lightning_rod:c56f53 " +
  "lilac:9b7d93 lily_of_the_valley:7baf5f lily_pad:45612b lime_candle:62ac17 lime_carpet:70b91a lime_concrete:5ea919 lime_concrete_powder:7dbd2a " +
  "lime_glazed_terracotta:a3c637 lime_shulker_box:64ad17 lime_stained_glass:7fcd19 lime_stained_glass_pane:7ac418 lime_terracotta:687635 lime_wool:70b91a " +
  "lodestone:939599 log:6d5532 log2:50412d loom:8e775c magenta_candle:a12e99 magenta_carpet:be45b4 magenta_concrete:a9309f magenta_concrete_powder:c154b9 " +
  "magenta_glazed_terracotta:d064c0 magenta_shulker_box:ae36a4 magenta_stained_glass:b14bd7 magenta_stained_glass_pane:ab49d0 magenta_terracotta:96586d " +
  "magenta_wool:be45b4 magma:8e3f1f magma_block:8e3f1f mangrove_button:763631 mangrove_door:71312f mangrove_fence:763631 mangrove_fence_gate:763631 " +
  "mangrove_leaves:31571c mangrove_log:67312a mangrove_planks:763631 mangrove_pressure_plate:763631 mangrove_propagule:60af54 mangrove_roots:4b3c27 " +
  "mangrove_slab:763631 mangrove_stairs:763631 mangrove_trapdoor:6f2f2a mangrove_wood:544329 medium_amethyst_bud:9e78ca melon:6f911f melon_stem:9a9a9a " +
  "moss_block:596e2d moss_carpet:596e2d mossy_cobblestone:6e775f mossy_cobblestone_slab:6e775f mossy_cobblestone_stairs:6e775f " +
  "mossy_cobblestone_wall:6e775f mossy_stone_brick_slab:737969 mossy_stone_brick_stairs:737969 mossy_stone_brick_wall:737969 mossy_stone_bricks:737969 " +
  "mud:3c393d mud_brick_slab:89684f mud_brick_stairs:89684f mud_brick_wall:89684f mud_bricks:89684f muddy_mangrove_roots:463b2d mushroom_stem:cbc5ba " +
  "mycelium:6f6365 nether_brick_fence:2c161a nether_brick_slab:2c161a nether_brick_stairs:2c161a nether_brick_wall:2c161a nether_bricks:2c161a " +
  "nether_gold_ore:73372a nether_portal:580cbf nether_quartz_ore:76423e nether_sprouts:149785 nether_wart:761316 nether_wart_block:730302 " +
  "netherite_block:433d40 netherrack:622626 note_block:593b29 oak_button:a2834f oak_door:8d6f42 oak_fence:a2834f oak_fence_gate:a2834f oak_leaves:376220 " +
  "oak_log:977a49 oak_planks:a2834f oak_pressure_plate:a2834f oak_sapling:4e6b29 oak_slab:a2834f oak_stairs:a2834f oak_trapdoor:7d6339 oak_wood:6d5533 " +
  "observer:626262 obsidian:0f0b19 ochre_froglight:fbf5cf open_eyeblossom:857d80 orange_candle:db6409 orange_carpet:f17614 orange_concrete:e06101 " +
  "orange_concrete_powder:e38420 orange_glazed_terracotta:9b935c orange_shulker_box:ea6a09 orange_stained_glass:d77f32 orange_stained_glass_pane:d07a30 " +
  "orange_terracotta:a25426 orange_tulip:5d8e1f orange_wool:f17614 oxeye_daisy:b3ca8f oxidized_chiseled_copper:54a284 oxidized_copper:52a385 " +
  "oxidized_copper_bulb:46846d oxidized_copper_door:52a085 oxidized_copper_grate:52a183 oxidized_copper_trapdoor:54a184 oxidized_cut_copper:509a7e " +
  "oxidized_cut_copper_slab:509a7e oxidized_cut_copper_stairs:509a7e packed_ice:8eb4fa packed_mud:8e6b50 pale_hanging_moss:636862 pale_moss_block:6b7069 " +
  "pale_moss_carpet:6b7069 pale_oak_button:e4dad8 pale_oak_door:d8d0cf pale_oak_fence:e4dad8 pale_oak_fence_gate:e4dad8 pale_oak_leaves:757a73 " +
  "pale_oak_log:c7bdbc pale_oak_planks:e4dad8 pale_oak_pressure_plate:e4dad8 pale_oak_sapling:6e6a64 pale_oak_slab:e4dad8 pale_oak_stairs:e4dad8 " +
  "pale_oak_trapdoor:e6dcdb pale_oak_wood:584e4b pearlescent_froglight:f6f0f0 peony:827f8b petrified_oak_slab:a2834f pink_candle:d0668e " +
  "pink_carpet:ee8dac pink_concrete:d6658f pink_concrete_powder:e599b5 pink_glazed_terracotta:eb9bb6 pink_petals:f7b5db pink_shulker_box:e67a9e " +
  "pink_stained_glass:f27fa5 pink_stained_glass_pane:e97aa0 pink_terracotta:a24e4f pink_tulip:639d4e pink_wool:ee8dac piston:998055 pitcher_crop:c2a667 " +
  "planks:a2824e podzol:5c3f18 polished_andesite:848786 polished_andesite_slab:848786 polished_andesite_stairs:848786 polished_basalt:636365 " +
  "polished_blackstone:353139 polished_blackstone_brick_slab:302b32 polished_blackstone_brick_stairs:302b32 polished_blackstone_brick_wall:302b32 " +
  "polished_blackstone_bricks:302b32 polished_blackstone_button:353139 polished_blackstone_pressure_plate:353139 polished_blackstone_slab:353139 " +
  "polished_blackstone_stairs:353139 polished_blackstone_wall:353139 polished_deepslate:484949 polished_deepslate_slab:484949 " +
  "polished_deepslate_stairs:484949 polished_deepslate_wall:484949 polished_diorite:c1c1c3 polished_diorite_slab:c1c1c3 polished_diorite_stairs:c1c1c3 " +
  "polished_granite:9a6b59 polished_granite_slab:9a6b59 polished_granite_stairs:9a6b59 polished_tuff:626864 polished_tuff_slab:626864 " +
  "polished_tuff_stairs:626864 polished_tuff_wall:626864 poppy:814126 potatoes:3b8229 potted_azalea_bush:657b30 potted_flowering_azalea_bush:737846 " +
  "powder_snow:f8fdfd powered_rail:8a6e4a prismarine:63a292 prismarine_brick_slab:63ac9e prismarine_brick_stairs:63ac9e prismarine_bricks:63ac9e " +
  "prismarine_slab:63a292 prismarine_stairs:63a292 prismarine_wall:63a292 pumpkin:c67718 pumpkin_stem:9a9a9a purple_candle:69229f purple_carpet:7a2aad " +
  "purple_concrete:64209c purple_concrete_powder:8438b2 purple_glazed_terracotta:6e3098 purple_shulker_box:67209c purple_stained_glass:7f3eb1 " +
  "purple_stained_glass_pane:7a3dab purple_terracotta:764656 purple_wool:7a2aad purpur_block:aa7eaa purpur_pillar:ac80ab purpur_slab:aa7eaa " +
  "purpur_stairs:aa7eaa quartz_block:ece6df quartz_bricks:ebe5de quartz_pillar:ebe6df quartz_slab:ece6df quartz_stairs:ece6df rail:7e7059 " +
  "raw_copper_block:9a6a4f raw_gold_block:dea92f raw_iron_block:a6886b red_candle:992724 red_carpet:a12723 red_concrete:8e2121 red_concrete_powder:a83633 " +
  "red_glazed_terracotta:b63c35 red_mushroom:d94b44 red_mushroom_block:c82f2d red_nether_brick_slab:460709 red_nether_brick_stairs:460709 " +
  "red_nether_brick_wall:460709 red_nether_bricks:460709 red_sand:bf6721 red_sandstone:b5621f red_sandstone_slab:bb631d red_sandstone_stairs:bb631d " +
  "red_sandstone_wall:bb631d red_shulker_box:8c1f1e red_stained_glass:983232 red_stained_glass_pane:933030 red_terracotta:8f3d2f red_tulip:5a8121 " +
  "red_wool:a12723 redstone_block:b01905 redstone_lamp:5f371e redstone_ore:8c6e6e redstone_torch:b63b2c reinforced_deepslate:50534f repeater:a09d9c " +
  "repeating_command_block:816fb0 resin_block:d96319 resin_brick_slab:ce5918 resin_brick_stairs:ce5918 resin_brick_wall:ce5918 resin_bricks:ce5918 " +
  "resin_clump:df701b respawn_anchor:4c1896 rooted_dirt:90684d rose_bush:834225 sand:dbcfa3 sandstone:e0d6aa sandstone_slab:d8cb9c " +
  "sandstone_stairs:d8cb9c sandstone_wall:d8cb9c scaffolding:aa8449 sculk:0d1c22 sculk_catalyst:0f2026 sculk_sensor:074654 sculk_shrieker:c7cdaa " +
  "sculk_vein:08313b sea_lantern:acc8bf sea_pickle:5a6128 seagrass:337e09 short_grass:4c6a2f shroomlight:f19347 shulker_box:8b618b slime_block:6fc05b " +
  "small_amethyst_bud:8463c0 small_dripleaf:5f782e smithing_table:393b47 smoker:555451 smooth_basalt:49484e smooth_quartz:ede6e0 " +
  "smooth_quartz_slab:ede6e0 smooth_quartz_stairs:ede6e0 smooth_red_sandstone:b5621f smooth_red_sandstone_slab:b5621f smooth_red_sandstone_stairs:b5621f " +
  "smooth_sandstone:e0d6aa smooth_sandstone_slab:e0d6aa smooth_sandstone_stairs:e0d6aa smooth_stone:9f9f9f smooth_stone_slab:a8a8a8 snow:f0fafa " +
  "snow_block:f9fefe snow_layer:f0fafa soul_fire:38ccd1 soul_lantern:476372 soul_sand:513e33 soul_soil:4c3a2f soul_torch:6d735a spawner:242e3f " +
  "sponge:c4c04b spore_blossom:cf619f spruce_button:735531 spruce_door:6a5031 spruce_fence:735531 spruce_fence_gate:735531 spruce_leaves:304c30 " +
  "spruce_log:6d502f spruce_planks:735531 spruce_pressure_plate:735531 spruce_sapling:2d3c25 spruce_slab:735531 spruce_stairs:735531 " +
  "spruce_trapdoor:684f30 spruce_wood:3b2611 stained_hardened_clay:8c6450 stone:7d7d7d stone_brick_slab:7a7a7a stone_brick_stairs:7a7a7a " +
  "stone_brick_wall:7a7a7a stone_bricks:7a7a7a stone_button:7e7e7e stone_pressure_plate:7e7e7e stone_slab:7e7e7e stone_stairs:7e7e7e stonebrick:7a797a " +
  "stonecutter:7b776f stripped_acacia_log:a65b34 stripped_acacia_wood:af5d3c stripped_bamboo_block:b29f49 stripped_birch_log:bfac74 " +
  "stripped_birch_wood:c5b076 stripped_cherry_log:dda59e stripped_cherry_wood:d79195 stripped_crimson_hyphae:89395a stripped_crimson_stem:7a3853 " +
  "stripped_dark_oak_log:422c17 stripped_dark_oak_wood:493924 stripped_jungle_log:a67b52 stripped_jungle_wood:ab8555 stripped_mangrove_log:6d2c2b " +
  "stripped_mangrove_wood:783630 stripped_oak_log:a0824d stripped_oak_wood:b19056 stripped_pale_oak_log:ebe3e2 stripped_pale_oak_wood:f6eeed " +
  "stripped_spruce_log:6a502f stripped_spruce_wood:745a34 stripped_warped_hyphae:3a9794 stripped_warped_stem:34817c structure_block:594a5a " +
  "sugar_cane:4d8d20 sunflower:32811b suspicious_gravel:827d7c suspicious_sand:dacc9f sweet_berry_bush:2b5a38 tall_grass:4f6d30 tall_seagrass:3a8a0e " +
  "target:e2aa9e terracotta:985e44 tinted_glass:2b272d tnt:8f3e36 torch:8b7140 torchflower:65654d torchflower_crop:1d6243 trapped_chest:a07028 " +
  "tripwire:818181 tripwire_hook:8f8576 tube_coral:3053c5 tube_coral_block:3157cf tube_coral_fan:335cd1 tuff:6c6d67 tuff_brick_slab:62675f " +
  "tuff_brick_stairs:62675f tuff_brick_wall:62675f tuff_bricks:62675f tuff_slab:6c6d67 tuff_stairs:6c6d67 tuff_wall:6c6d67 turtle_egg:e4e3c0 " +
  "twisting_vines:148f7c twisting_vines_plant:14887a vault:37464f verdant_froglight:e5f4e4 vine:3c5525 warped_button:2b6963 warped_door:2d7f79 " +
  "warped_fence:2b6963 warped_fence_gate:2b6963 warped_fungus:4a6d58 warped_hyphae:3a3b4e warped_nylium:2b7265 warped_planks:2b6963 " +
  "warped_pressure_plate:2b6963 warped_roots:148a7c warped_slab:2b6963 warped_stairs:2b6963 warped_stem:356e6e warped_trapdoor:2f7870 " +
  "warped_wart_block:177879 water:3a62be waxed_chiseled_copper:b8654a waxed_copper_block:c06c50 waxed_copper_bulb:9c5739 waxed_copper_door:c16d53 " +
  "waxed_copper_grate:c06c4f waxed_copper_trapdoor:bf6a50 waxed_cut_copper:bf6b51 waxed_cut_copper_slab:bf6b51 waxed_cut_copper_stairs:bf6b51 " +
  "waxed_exposed_chiseled_copper:9b7765 waxed_exposed_copper:a17e68 waxed_exposed_copper_bulb:876c5a waxed_exposed_copper_door:a47b6a " +
  "waxed_exposed_copper_grate:a27e69 waxed_exposed_copper_trapdoor:a17d69 waxed_exposed_cut_copper:9b7a65 waxed_exposed_cut_copper_slab:9b7a65 " +
  "waxed_exposed_cut_copper_stairs:9b7a65 waxed_lightning_rod:c56f53 waxed_oxidized_chiseled_copper:54a284 waxed_oxidized_copper:52a385 " +
  "waxed_oxidized_copper_bulb:46846d waxed_oxidized_copper_door:52a085 waxed_oxidized_copper_grate:52a183 waxed_oxidized_copper_trapdoor:54a184 " +
  "waxed_oxidized_cut_copper:509a7e waxed_oxidized_cut_copper_slab:509a7e waxed_oxidized_cut_copper_stairs:509a7e waxed_weathered_chiseled_copper:69976f " +
  "waxed_weathered_copper:6c996e waxed_weathered_copper_bulb:5c7f63 waxed_weathered_copper_door:6e976e waxed_weathered_copper_grate:6a996f " +
  "waxed_weathered_copper_trapdoor:6d996e waxed_weathered_cut_copper:6d916c waxed_weathered_cut_copper_slab:6d916c " +
  "waxed_weathered_cut_copper_stairs:6d916c weathered_chiseled_copper:69976f weathered_copper:6c996e weathered_copper_bulb:5c7f63 " +
  "weathered_copper_door:6e976e weathered_copper_grate:6a996f weathered_copper_trapdoor:6d996e weathered_cut_copper:6d916c " +
  "weathered_cut_copper_slab:6d916c weathered_cut_copper_stairs:6d916c weeping_vines:690100 weeping_vines_plant:85100c wet_sponge:abb546 wheat:098010 " +
  "white_candle:d2d9da white_carpet:eaeced white_concrete:cfd5d6 white_concrete_powder:e2e3e4 white_glazed_terracotta:bdd4cb white_shulker_box:d8dddd " +
  "white_stained_glass:ffffff white_stained_glass_pane:f5f5f5 white_terracotta:d2b2a1 white_tulip:5ea547 white_wool:eaeced wither_rose:292d17 wool:dcdcdc " +
  "yellow_candle:d1a532 yellow_carpet:f9c628 yellow_concrete:f1af15 yellow_concrete_powder:e9c737 yellow_glazed_terracotta:eac059 " +
  "yellow_shulker_box:f8bd1d yellow_stained_glass:e5e532 yellow_stained_glass_pane:dddd30 yellow_terracotta:ba8523 yellow_wool:f9c628 ";

export const BLOCK_COLORS = new Map<string, number>(
  DATA.trim()
    .split(" ")
    .map((row) => {
      const i = row.indexOf(":");
      return [row.slice(0, i), parseInt(row.slice(i + 1), 16)] as [string, number];
    })
);
