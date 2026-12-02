// Copyright ProjectGame. All Rights Reserved.

using UnrealBuildTool;

public class ProjectGame : ModuleRules
{
	public ProjectGame(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		// Flat Core/, Tests/ ... layout (TDD-001 §2.2): module root is the include base ("Core/BenchmarkSubsystem.h").
		PublicIncludePaths.Add(ModuleDirectory);

		PublicDependencyModuleNames.AddRange(new string[]
		{
			"Core",
			"CoreUObject",
			"Engine",
			"InputCore",
			"EnhancedInput",
			"GameplayAbilities",
			"GameplayTags",
			"GameplayTasks",
			"NetCore"
		});

		PrivateDependencyModuleNames.AddRange(new string[]
		{
			"RHI",
			"RenderCore",
			"Json"
		});
	}
}
