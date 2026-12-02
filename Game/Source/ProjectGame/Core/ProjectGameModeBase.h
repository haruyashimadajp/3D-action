// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "ProjectGameModeBase.generated.h"

/** Phase 0 minimal game mode: wires AProjectPlayerController (and thus UProjectCheatManager). */
UCLASS()
class PROJECTGAME_API AProjectGameModeBase : public AGameModeBase
{
	GENERATED_BODY()

public:
	AProjectGameModeBase();
};
