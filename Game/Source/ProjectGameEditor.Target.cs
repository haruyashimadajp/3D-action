// Copyright ProjectGame. All Rights Reserved.

using UnrealBuildTool;
using System.Collections.Generic;

public class ProjectGameEditorTarget : TargetRules
{
	public ProjectGameEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.Latest;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		ExtraModuleNames.AddRange(new string[] { "ProjectGame", "ProjectGameEditor" });
	}
}
