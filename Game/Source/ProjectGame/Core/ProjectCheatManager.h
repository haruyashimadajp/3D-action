// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/CheatManager.h"
#include "ProjectCheatManager.generated.h"

/** Interactive cheat entry points. Forwards to global console commands registered by runtime subsystems. */
UCLASS()
class PROJECTGAME_API UProjectCheatManager : public UCheatManager
{
	GENERATED_BODY()

public:
	/** Forwards to the global console command `Bench.RunAllCameras` (UBenchmarkSubsystem). */
	UFUNCTION(Exec)
	void BenchRunAllCameras();
};
