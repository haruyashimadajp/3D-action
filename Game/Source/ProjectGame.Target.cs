// Copyright ProjectGame. All Rights Reserved.

using UnrealBuildTool;
using System.Collections.Generic;

public class ProjectGameTarget : TargetRules
{
	public ProjectGameTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Game;
		DefaultBuildSettings = BuildSettingsVersion.Latest;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		ExtraModuleNames.Add("ProjectGame");
	}
}
