// Copyright ProjectGame. All Rights Reserved.

#include "Core/ProjectCheatManager.h"
#include "Core/BenchmarkSubsystem.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "ProjectGame.h"

void UProjectCheatManager::BenchRunAllCameras()
{
#if !UE_BUILD_SHIPPING
	UWorld* World = GetWorld();
	UGameInstance* GameInstance = World ? World->GetGameInstance() : nullptr;
	if (UBenchmarkSubsystem* Bench = GameInstance ? GameInstance->GetSubsystem<UBenchmarkSubsystem>() : nullptr)
	{
		Bench->RunAllCameras();
	}
	else
	{
		UE_LOG(LogProjectGame, Warning, TEXT("BenchRunAllCameras: UBenchmarkSubsystem unavailable."));
	}
#endif
}
