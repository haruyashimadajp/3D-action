// Copyright ProjectGame. All Rights Reserved.

#include "Core/ProjectPlayerController.h"
#include "Core/ProjectCheatManager.h"

AProjectPlayerController::AProjectPlayerController()
{
	CheatClass = UProjectCheatManager::StaticClass();
}
