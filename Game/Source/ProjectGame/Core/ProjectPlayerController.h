// Copyright ProjectGame. All Rights Reserved.

#pragma once

#include "CoreMinimal.h"
#include "GameFramework/PlayerController.h"
#include "ProjectPlayerController.generated.h"

/** Phase 0 minimal player controller. APlayerController::CheatClass is not config-driven, so it is set here. */
UCLASS()
class PROJECTGAME_API AProjectPlayerController : public APlayerController
{
	GENERATED_BODY()

public:
	AProjectPlayerController();
};
