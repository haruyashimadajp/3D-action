// Copyright ProjectGame. All Rights Reserved.

using UnrealBuildTool;

public class ProjectGameEditor : ModuleRules
{
	public ProjectGameEditor(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

		PublicDependencyModuleNames.AddRange(new string[] { "Core", "CoreUObject", "Engine" });
		PrivateDependencyModuleNames.AddRange(new string[] { "UnrealEd", "ProjectGame" });
	}
}
