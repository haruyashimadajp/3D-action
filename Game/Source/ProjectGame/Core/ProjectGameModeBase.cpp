// Copyright ProjectGame. All Rights Reserved.

#include "Core/ProjectGameModeBase.h"
#include "Core/ProjectPlayerController.h"

AProjectGameModeBase::AProjectGameModeBase()
{
	PlayerControllerClass = AProjectPlayerController::StaticClass();
}
